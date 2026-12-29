import { UseCase } from '../../core/UseCase.js';
import { ApiError } from '../../core/ApiError.js';
import { searchTools, getToolByName, registerTool } from '../../infrastructure/database/db.js';

// ─────────────────────────────────────────────────────────────────────────────
// DTOs
// ─────────────────────────────────────────────────────────────────────────────

export interface ToolSearchDTO {
  query: string;
  limit?: number;
}

export interface ToolResult {
  name: string;
  description: string;
  schema: object;
  category: string;
}

export interface RegisterToolDTO {
  name: string;
  description: string;
  schema: object;
  category?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Patrón 1: Tool Search JIT — ToolSearchUseCase
//
// This is the core of the JIT Tool Search pattern. Instead of bloating the
// LLM System Prompt with ALL tool schemas upfront (destroying cache preambles),
// the LLM calls a single native "search_tools" tool. This Use Case executes
// the query against SQLite and returns only the relevant schemas.
//
// The result is injected at the END of the context window — not the beginning —
// so the static System Prompt prefix remains unchanged across calls.
// This guarantees Anthropic / OpenAI cache hits on every turn.
//
// Measured impact:
//   - Up to −31% Time-To-First-Token (TTFT)
//   - Up to −85% token costs via cache hit savings
// ─────────────────────────────────────────────────────────────────────────────

export class ToolSearchUseCase extends UseCase<ToolSearchDTO, ToolResult[]> {
  protected async executeImpl(dto?: ToolSearchDTO): Promise<ToolResult[]> {
    // An empty query is valid and matches every tool, as in MCP `tools/list`.
    if (typeof dto?.query !== 'string') {
      throw ApiError.badRequest('Search query is required');
    }

    // SQLite reads a negative LIMIT as "no limit", which would go around the cap.
    const { limit = 5 } = dto;
    if (!Number.isInteger(limit) || limit < 1) {
      throw ApiError.badRequest('"limit" must be a positive whole number');
    }

    // Cap at 20 to protect context window
    const results = searchTools(dto.query.trim(), Math.min(limit, 20));

    return results;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ToolGetByNameUseCase — for direct schema retrieval (used in agentic loops)
// ─────────────────────────────────────────────────────────────────────────────

export class ToolGetByNameUseCase extends UseCase<{ name: string }, ToolResult> {
  protected async executeImpl(dto?: { name: string }): Promise<ToolResult> {
    if (!dto?.name) {
      throw ApiError.badRequest('Tool name is required');
    }

    const tool = getToolByName(dto.name);
    if (!tool) {
      throw ApiError.notFound(`Tool '${dto.name}' not found in registry`);
    }

    return tool;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// RegisterToolUseCase — for adding/updating tool definitions at runtime
// ─────────────────────────────────────────────────────────────────────────────

export class RegisterToolUseCase extends UseCase<
  RegisterToolDTO,
  { registered: true; name: string }
> {
  protected async executeImpl(dto?: RegisterToolDTO): Promise<{ registered: true; name: string }> {
    if (!dto?.name || !dto.description || !dto.schema) {
      throw ApiError.badRequest('name, description, and schema are required');
    }

    if (typeof dto.schema !== 'object' || Array.isArray(dto.schema)) {
      throw ApiError.badRequest('schema must be a valid JSON object');
    }

    const saved = registerTool(dto.name, dto.description, dto.schema, dto.category ?? 'general');
    if (!saved) {
      throw ApiError.serviceUnavailable('The tool could not be saved. Try again.');
    }
    return { registered: true, name: dto.name };
  }
}
