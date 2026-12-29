import { Router, Request, Response, NextFunction, RequestHandler } from 'express';
import { z } from 'zod';
import { apiKeyAuth, requirePermissions } from '../middleware/apiKeyAuth.js';
import {
  ToolSearchUseCase,
  ToolGetByNameUseCase,
  RegisterToolUseCase,
} from '../../application/useCases/tool-search.usecase.js';
import { ApiError } from '../../core/ApiError.js';

// The database logs a value it cannot save and goes on, so whatever gets past this
// is answered as registered without being there.
const registerToolBody = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  schema: z.record(z.string(), z.unknown()),
  category: z.string().optional(),
});

/**
 * Tool Registry Routes — Patrón 1: JIT Tool Search
 *
 * Endpoints:
 *   POST   /api/tools/search      ← LLM calls this via the native `search_tools` tool
 *   GET    /api/tools/:name       ← Exact schema retrieval (used in agentic loops)
 *   POST   /api/tools/register    ← Add / update a tool definition at runtime
 *
 * Auth is the front gate (router.use), followed by any cross-cutting chain
 * (rate limiter) passed from server.ts — so the limiter keys by req.user.apiKeyId.
 */
export function createToolRoutes(postAuthChain: RequestHandler[] = []): Router {
  const router = Router();

  // P2 middleware order: authenticate first, then the per-key rate limiter.
  router.use(apiKeyAuth, ...postAuthChain);

  const toolSearchUseCase = new ToolSearchUseCase();
  const toolGetByNameUseCase = new ToolGetByNameUseCase();
  const registerToolUseCase = new RegisterToolUseCase();

  // ─── POST /api/tools/search ─────────────────────────────────────────────────
  // Primary JIT endpoint. The LLM emits tool_use: { name: "search_tools",
  // args: { query: "..." } }. The agentic loop in invoke-model.usecase.ts
  // calls this endpoint and injects the returned schemas at the END of the
  // context window so the static System Prompt prefix stays cache-valid.
  // An empty query lists the registry (the Tool Explorer opens with one).
  router.post('/search', async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Express 5 leaves `req.body` undefined when no parser matches the Content-Type.
      const { query, limit } = (req.body ?? {}) as { query?: string; limit?: number };

      if (typeof query !== 'string') {
        throw ApiError.badRequest('Body must include a "query" string');
      }

      const results = await toolSearchUseCase.execute({
        query,
        ...(limit !== undefined && { limit }),
      });

      // Return schemas formatted for direct injection into LLM context
      res.json({
        count: results.length,
        system_hint:
          'Inject these schemas at the end of the context window to preserve cache preamble.',
        tools: results,
      });
    } catch (err) {
      next(err);
    }
  });

  // ─── GET /api/tools/:name ────────────────────────────────────────────────────
  // Exact-match retrieval used during recursive agentic loops when the model
  // already knows the tool name and only needs the schema.
  router.get('/:name', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name } = req.params as { name: string };
      const tool = await toolGetByNameUseCase.execute({ name });
      res.json(tool);
    } catch (err) {
      next(err);
    }
  });

  // ─── POST /api/tools/register ────────────────────────────────────────────────
  // Allows registering or updating tool definitions at runtime without a
  // server restart. Useful for plugin-based tool discovery.
  //
  // WRITE is admin-only. Registration does an INSERT OR REPLACE on definitions
  // that are injected verbatim into the LLM context, so any read-only key could
  // otherwise rewrite the description/schema of an existing tool and steer every
  // other tenant's agent. Search and get stay open to any valid key.
  router.post(
    '/register',
    requirePermissions(['admin']),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = registerToolBody.safeParse(req.body);
        if (!body.success) {
          const fields = body.error.issues.map((issue) => issue.path.join('.') || 'body');
          throw ApiError.badRequest(`Missing or invalid: ${fields.join(', ')}`);
        }
        const { name, description, schema, category } = body.data;
        const result = await registerToolUseCase.execute({
          name,
          description,
          schema,
          ...(category !== undefined && { category }),
        });
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
