import { Router, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  McpAuthenticatedRequest,
  authenticateMcpToken,
  mcpRateLimiter,
} from '../middleware/mcpAuth';
import { createMcpServer } from '../mcp/server';

const router = Router();

// All MCP requests require a valid Bearer MCP token before reaching the protocol handler
router.use(authenticateMcpToken);
router.use(mcpRateLimiter);

router.post('/', async (req: McpAuthenticatedRequest, res: Response): Promise<void> => {
  if (!req.mcpAuth) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'נדרש אימות MCP',
      },
      id: null,
    });
    return;
  }

  const server = await createMcpServer(req.mcpAuth);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // Stateless mode
    enableJsonResponse: true,
  });

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  };

  res.on('close', cleanup);

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('MCP POST request error:', error);
    cleanup();
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'שגיאה פנימית בשרת ה-MCP',
        },
        id: null,
      });
    }
  }
});

// Stateless Streamable HTTP server does not maintain standalone GET SSE streams or sessions
const handleMethodNotAllowed = (_req: McpAuthenticatedRequest, res: Response): void => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Method not allowed.',
    },
    id: null,
  });
};

router.get('/', handleMethodNotAllowed);
router.delete('/', handleMethodNotAllowed);

export default router;
