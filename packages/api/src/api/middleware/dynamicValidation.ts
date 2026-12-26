import { Request, Response, NextFunction } from 'express';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { SchemaRegistry } from '../../infrastructure/ai/registry.js';
import { ApiError } from '../../core/ApiError.js';
import { logger } from '../../core/logger.js';

/**
 * Interface for validation error details
 */
interface ValidationErrorDetail {
  field: string;
  message: string;
  value?: any;
  allowedValues?: any[];
}

/**
 * Interface for validation result
 */
interface ValidationResult {
  isValid: boolean;
  errors: ValidationErrorDetail[];
}

/**
 * Build an AJV instance with the formats and keywords the model schemas use
 * @param options - Whether text values are converted to the type the schema declares
 * @returns Configured AJV instance
 */
function createAjv({ coerceTypes }: { coerceTypes: boolean }): Ajv {
  const ajv = new Ajv({
    allErrors: true,
    verbose: true,
    strict: false,
    removeAdditional: false,
    coerceTypes,
  });

  // Add common JSON Schema formats (email, date, uri, etc.)
  addFormats(ajv);

  // Custom error messages for better user experience
  ajv.addKeyword({
    keyword: 'errorMessage',
    type: 'object',
    schemaType: 'object',
    compile: (_schema: any) => (_data: any) => {
      // This is handled by the custom error formatting below
      return true;
    },
  });

  return ajv;
}

/**
 * Create a dynamic validation middleware factory
 * @param schemaRegistry - Instance of SchemaRegistry to get schemas from
 * @returns Express middleware function
 */
export function createDynamicValidationMiddleware(schemaRegistry: SchemaRegistry) {
  // A multipart form only carries text, so its numbers and booleans arrive as
  // strings ('10', 'true') and are converted to the type the schema declares.
  // JSON has real types, so a string where a number belongs is still an error.
  const jsonAjv = createAjv({ coerceTypes: false });
  const multipartAjv = createAjv({ coerceTypes: true });

  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      // Extract modelId from request parameters
      const modelId = req.params['modelId'];

      if (!modelId) {
        throw ApiError.badRequest('Model ID is required in request parameters');
      }

      // Get schema from registry
      let configSchema: any;
      try {
        configSchema = schemaRegistry.getSchema(modelId);
      } catch (error) {
        throw ApiError.notFound(`No validation schema found for model: ${modelId}`);
      }

      // Validate request body against schema
      // (multer sets `req.files` to an array only when it parsed a multipart body)
      const ajv = Array.isArray(req.files) ? multipartAjv : jsonAjv;
      const validationResult = validateRequestBody(req.body, configSchema, ajv);

      if (!validationResult.isValid) {
        const errorResponse = {
          error: {
            name: 'ValidationError',
            message: 'Request body validation failed',
            statusCode: 400,
            timestamp: new Date().toISOString(),
            path: req.path,
            method: req.method,
            details: validationResult.errors,
          },
        };

        logger.warn(`❌ Validation failed for model ${modelId}`, {
          errors: validationResult.errors,
          body: req.body,
          timestamp: new Date().toISOString(),
        });

        res.status(400).json(errorResponse);
        return;
      }

      // Validation successful, continue to next middleware
      logger.info(`✅ Validation passed for model ${modelId}`);
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Rewrites multipart file properties for runtime validation.
 *
 * Model schemas declare uploads with the OpenAPI convention
 * `{ type: 'string', format: 'binary' }`, but at validation time the field
 * holds the parsed multer file OBJECT (fieldname/mimetype/size/buffer), bridged
 * into the body by the route. Validating the wire schema as-is rejected every
 * legitimate upload with a type error, so binary properties are validated here
 * for presence and object shape; content rules (mimetype, size) stay in the
 * plugin, which already enforces them.
 */
function toRuntimeSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(toRuntimeSchema);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  const source = schema as Record<string, unknown>;
  if (source['format'] === 'binary') {
    return { type: 'object', description: source['description'] };
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    result[key] = toRuntimeSchema(value);
  }
  return result;
}

/**
 * Validate request body against JSON schema using AJV
 * @param body - Request body to validate
 * @param schema - JSON Schema to validate against
 * @param ajv - AJV instance
 * @returns Validation result with detailed errors
 */
function validateRequestBody(body: any, schema: any, ajv: Ajv): ValidationResult {
  // Compile the schema (with binary/file properties adapted to their runtime shape)
  const validate = ajv.compile(toRuntimeSchema(schema) as object);

  // Perform validation
  const isValid = validate(body);

  if (isValid) {
    return {
      isValid: true,
      errors: [],
    };
  }

  // Format validation errors for better user experience
  const errors: ValidationErrorDetail[] =
    validate.errors?.map((error) => {
      const field = error.instancePath ? error.instancePath.substring(1) : error.schemaPath;

      const allowedValues = getAllowedValues(error);
      return {
        field: field || 'root',
        message: formatErrorMessage(error),
        value: error.data,
        ...(allowedValues !== undefined ? { allowedValues } : {}),
      };
    }) || [];

  return {
    isValid: false,
    errors,
  };
}

/**
 * Format AJV error message for better user experience
 * @param error - AJV validation error
 * @returns Formatted error message
 */
function formatErrorMessage(error: any): string {
  const { keyword, params, message } = error;

  switch (keyword) {
    case 'required':
      return `Field '${params.missingProperty}' is required`;

    case 'type':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must be of type ${params.type}`;

    case 'format':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must be a valid ${params.format}`;

    case 'minimum':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must be at least ${params.limit}`;

    case 'maximum':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must be at most ${params.limit}`;

    case 'minLength':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must be at least ${params.limit} characters long`;

    case 'maxLength':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must be at most ${params.limit} characters long`;

    case 'pattern':
      return `Field '${error.instancePath?.substring(1) || 'root'}' does not match the required pattern`;

    case 'enum':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must be one of: ${params.allowedValues.join(', ')}`;

    case 'additionalProperties':
      return `Field '${error.instancePath?.substring(1) || 'root'}' contains additional properties not allowed in schema`;

    case 'uniqueItems':
      return `Field '${error.instancePath?.substring(1) || 'root'}' must contain unique items`;

    default:
      return (
        message || `Validation failed for field '${error.instancePath?.substring(1) || 'root'}'`
      );
  }
}

/**
 * Get allowed values for enum validation errors
 * @param error - AJV validation error
 * @returns Array of allowed values or undefined
 */
function getAllowedValues(error: any): any[] | undefined {
  if (error.keyword === 'enum' && error.params?.allowedValues) {
    return error.params.allowedValues;
  }
  return undefined;
}

/**
 * Middleware for validating specific fields in request body
 * @param fieldPath - Dot notation path to the field to validate
 * @param schema - JSON Schema for the specific field
 * @returns Express middleware function
 */
export function validateField(fieldPath: string, schema: any) {
  const ajv = new Ajv({ allErrors: true });
  addFormats(ajv);

  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const fieldValue = getNestedValue(req.body, fieldPath);
      const validate = ajv.compile(schema);
      const isValid = validate(fieldValue);

      if (!isValid) {
        throw ApiError.validation(`Validation failed for field '${fieldPath}'`);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Get nested value from object using dot notation
 * @param obj - Object to get value from
 * @param path - Dot notation path
 * @returns Value at the specified path
 */
function getNestedValue(obj: any, path: string): any {
  return path.split('.').reduce((current, key) => current?.[key], obj);
}

/**
 * Middleware for validating query parameters
 * @param schema - JSON Schema for query parameters
 * @returns Express middleware function
 */
export function validateQuery(schema: any) {
  const ajv = new Ajv({ allErrors: true });
  addFormats(ajv);

  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const validate = ajv.compile(schema);
      const isValid = validate(req.query);

      if (!isValid) {
        throw ApiError.validation('Query parameters validation failed');
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
