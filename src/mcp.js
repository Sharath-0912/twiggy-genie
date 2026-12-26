// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { executeTool, toolDefinitions } from './tools.js';

function toolResult(result) {
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    structuredContent: result
  };
}

function toolError(error) {
  const payload = {
    error: {
      code: error.code || 'TOOL_ERROR',
      message: error.message || 'Tool failed.',
      details: error.details || null
    }
  };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload
  };
}

export function createMcpServer(commerce, user) {
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });
  for (const definition of toolDefinitions) {
    server.registerTool(
      definition.name,
      {
        title: definition.title,
        description: definition.description,
        inputSchema: definition.inputSchema,
        outputSchema: definition.outputSchema,
        annotations: definition.annotations
      },
      async (args) => {
        try {
          return toolResult(executeTool(commerce, user, definition.name, args || {}));
        } catch (error) {
          return toolError(error);
        }
      }
    );
  }
  return server;
}

/**
 * Stateless Streamable HTTP: a fresh MCP server/transport pair is created for
 * each authenticated HTTP request. User state lives in the commerce store and
 * is selected only from the bearer token, never from tool arguments.
 */
export async function handleMcpRequest(req, res, { auth, commerce }) {
  let user;
  try {
    user = auth.authenticate(req.headers.authorization);
  } catch (error) {
    res.status(error.status || 401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: error.message },
      id: null
    });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. Use POST for stateless Streamable HTTP.' },
      id: null
    });
    return;
  }

  const server = createMcpServer(commerce, user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });
  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
