import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpAuthContext } from '../types';
import { registerGetEventAttendeesTool } from './tools/getEventAttendees';

export const createMcpServer = (authContext: McpAuthContext): McpServer => {
  const server = new McpServer(
    {
      name: 'tishrei-entry-mcp',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Register tools according to the authenticated user's role and token scopes
  registerGetEventAttendeesTool(server, authContext);

  return server;
};
