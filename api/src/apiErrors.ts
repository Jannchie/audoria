import { z } from '@hono/zod-openapi'

// The body every API error answers with.

export const ErrorSchema = z.object({
  message: z.string(),
})

/** An error response for a route's OpenAPI description. */
export function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorSchema } } }
}
