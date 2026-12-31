import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpAuthContext } from '../types';
import { getTenantContext } from './ontology/contextLoader';
import { registerGetEventAttendeesTool } from './tools/getEventAttendees';
import { registerGetTenantContextTool } from './tools/getTenantContext';
import { registerQueryEntitiesTool } from './tools/queryEntities';

export const createMcpServer = async (
  authContext: McpAuthContext
): Promise<McpServer> => {
  const server = new McpServer(
    {
      name: 'tishrei-entry-mcp',
      version: '1.1.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Load tenant ontology context once per stateless MCP request (cached with TTL)
  const tenantContext = authContext.tenantId
    ? await getTenantContext(authContext.tenantId)
    : null;

  // Register tools according to the authenticated user's role, token scopes, and tenant ontology
  registerGetTenantContextTool(server, authContext, tenantContext);
  registerQueryEntitiesTool(server, authContext, tenantContext);
  registerGetEventAttendeesTool(server, authContext, tenantContext);

  return server;
};
