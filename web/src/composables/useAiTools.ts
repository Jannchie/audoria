import { useQuery } from '@tanstack/vue-query'
import { computed } from 'vue'

// Connecting AI tools to a server's MCP endpoint (api/src/mcp). A tool needs
// only the address: on first use it opens the browser to sign in, so what the
// page offers is that address and each tool's own way to add it.

/** Whether this server has the MCP endpoint (a self-hosted server with a key). */
export function useAiToolsAvailableQuery(enabled: () => boolean) {
  return useQuery({
    queryKey: ['mcp', 'available'],
    queryFn: async () => {
      const response = await fetch('/.well-known/oauth-protected-resource')
      return response.ok
    },
    enabled: computed(enabled),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

export interface AiToolLinks {
  /** The MCP endpoint, as a tool is given it. */
  address: string
  claudeCodeCommand: string
  cursorLink: string
  vscodeLink: string
}

export function aiToolLinks(origin: string): AiToolLinks {
  const address = `${origin}/mcp`
  return {
    address,
    claudeCodeCommand: `claude mcp add --transport http audoria ${address}`,
    // Cursor's install link takes the server's entry in mcp.json, base64.
    cursorLink: `cursor://anysphere.cursor-deeplink/mcp/install?name=audoria&config=${btoa(JSON.stringify({ url: address }))}`,
    // VS Code's takes the entry with its name, as URL-encoded JSON.
    vscodeLink: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'audoria', type: 'http', url: address }))}`,
  }
}
