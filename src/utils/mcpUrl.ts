import { Request } from 'express';

export const getMcpResourceUrl = (req: Request): string => {
  if (process.env.MCP_PUBLIC_URL) {
    return process.env.MCP_PUBLIC_URL.replace(/\/$/, '');
  }
  const host = req.get('host') || `localhost:${process.env.PORT || 3001}`;
  return `${req.protocol}://${host}/mcp`;
};

export const getOAuthIssuerUrl = (req: Request): string => {
  if (process.env.OAUTH_ISSUER_URL) {
    return process.env.OAUTH_ISSUER_URL.replace(/\/$/, '');
  }
  if (process.env.MCP_PUBLIC_URL) {
    try {
      return new URL(process.env.MCP_PUBLIC_URL).origin;
    } catch {
      return process.env.MCP_PUBLIC_URL.replace(/\/mcp\/?$/, '').replace(/\/$/, '');
    }
  }
  const host = req.get('host') || `localhost:${process.env.PORT || 3001}`;
  return `${req.protocol}://${host}`;
};

export const getFrontendUrl = (): string => {
  return (process.env.FRONTEND_URL || 'http://localhost:8080').replace(/\/$/, '');
};

export const normalizeResourceUrl = (rawUrl: string): string | null => {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.hash || parsed.username || parsed.password) {
      return null;
    }
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin.toLowerCase()}${normalizedPath}${parsed.search}`;
  } catch {
    return null;
  }
};

export const sanitizeHeaderParam = (value: string): string => {
  return value.replace(/["\\\r\n]/g, '');
};
