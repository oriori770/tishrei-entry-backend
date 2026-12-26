import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import dotenv from "dotenv";
import { connectDB } from "./config/database";
import { bootstrapSuperAdmin } from "./utils/bootstrapAdmin";
import seedUsers from "./utils/seedData";
// Import routes
import authRoutes from "./routes/auth";
import participantRoutes from "./routes/participants";
import eventRoutes from "./routes/events";
import entryRoutes from "./routes/entries";
import userRoutes from "./routes/users";
import logRoutes from "./routes/logs";
import statisticsRoutes from "./routes/statistics";
import recommendationRoutes from "./routes/recommendations";
import mcpRoutes from "./routes/mcp";
import wellKnownRoutes from "./routes/wellKnown";
import oauthRoutes from "./routes/oauth";
// Load environment variables
dotenv.config();

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3001;

// Body parsing middleware
app.use(express.json({ limit: "10mb", strict: false }));
app.use((req, res, next) => {
  if (req.body === null) {
    req.body = {};
  } else if (req.body !== undefined && typeof req.body !== "object") {
    res.status(400).json({
      success: false,
      error: "גוף הבקשה חייב להיות אובייקט JSON תקין",
    });
    return;
  }
  next();
});
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Security middleware
app.use(
  helmet({
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  })
);

// Rate limiting
const limiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 1 * 60 * 1000, // 1 minute
  max: Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 500, // limit each IP to 100 requests per windowMs
  message: {
    success: false,
    error: "יותר מדי בקשות, נסה שוב מאוחר יותר",
  },
});
app.use(limiter);

//

// CORS configuration
const isPublicMcpOrOAuthPath = (pathname: string): boolean => {
  return (
    pathname.startsWith("/.well-known/") ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname === "/oauth/register" ||
    pathname === "/oauth/token" ||
    pathname === "/oauth/revoke" ||
    pathname === "/oauth/authorize"
  );
};

const getAllowedOrigins = (): string[] => {
  const origins = ["https://tishrei-entry-guardian.vercel.app"];

  if (process.env.CORS_ORIGIN) {
    origins.push(
      ...process.env.CORS_ORIGIN.split(",")
        .map((o) => o.trim())
        .filter(Boolean)
    );
  }

  if (process.env.NODE_ENV !== "production") {
    origins.push(
      "http://localhost:8080",
      "http://127.0.0.1:8080",
      "http://localhost:6274",
      "http://127.0.0.1:6274"
    );
  }

  return Array.from(new Set(origins));
};

const mcpAllowedHeaders = [
  "Content-Type",
  "Authorization",
  "X-Requested-With",
  "Accept",
  "Mcp-Session-Id",
  "MCP-Protocol-Version",
  "Last-Event-ID",
];

const mcpExposedHeaders = ["Mcp-Session-Id", "WWW-Authenticate"];

const corsOptionsDelegate: cors.CorsOptionsDelegate<express.Request> = (
  req,
  callback
) => {
  if (isPublicMcpOrOAuthPath(req.path)) {
    callback(null, {
      origin: "*",
      credentials: false,
      methods: ["GET", "POST", "DELETE", "OPTIONS", "HEAD"],
      allowedHeaders: mcpAllowedHeaders,
      exposedHeaders: mcpExposedHeaders,
      preflightContinue: false,
      optionsSuccessStatus: 204,
    });
    return;
  }

  if (req.path === "/api/auth/google-redirect") {
    const allowedOrigins = getAllowedOrigins();
    callback(null, {
      origin: function (origin: string | undefined, originCallback: any) {
        if (!origin || origin === "https://accounts.google.com") {
          return originCallback(null, true);
        }
        const isVercelPreview =
          /^https:\/\/tishrei-entry-guardian-.*\.vercel\.app$/.test(origin);
        if (allowedOrigins.includes(origin) || isVercelPreview) {
          return originCallback(null, true);
        }
        return originCallback(new Error("Not allowed by CORS"));
      },
      credentials: false,
      methods: ["POST", "OPTIONS"],
      allowedHeaders: ["Content-Type"],
      preflightContinue: false,
      optionsSuccessStatus: 204,
    });
    return;
  }

  const allowedOrigins = getAllowedOrigins();
  callback(null, {
    origin: function (origin: string | undefined, originCallback: any) {
      if (!origin) return originCallback(null, true); // בקשות שלא מדפדפן (Postman, curl, MCP clients)
      const isVercelPreview =
        /^https:\/\/tishrei-entry-guardian-.*\.vercel\.app$/.test(origin);
      if (allowedOrigins.includes(origin) || isVercelPreview) {
        return originCallback(null, true);
      }
      return originCallback(new Error("Not allowed by CORS"));
    },
    credentials: false,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    allowedHeaders: mcpAllowedHeaders,
    exposedHeaders: mcpExposedHeaders,
    preflightContinue: false, // לא להמשיך ל־route אחרי OPTIONS
    optionsSuccessStatus: 204, // סטטוס נכון ל־preflight
  });
};

// הוספת ה‑middleware ל‑CORS לכל הבקשות
app.use(cors(corsOptionsDelegate));

// טיפול אוטומטי בכל בקשות OPTIONS לכל הנתיבים
app.options("*", cors(corsOptionsDelegate));

app.use(
  (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ): void => {
    if (req.method === "OPTIONS") {
      console.log("⚡ OPTIONS fallback triggered:", req.originalUrl);
      res.sendStatus(200); // לא חייב return כאן כי void
      return; // מוודא שהפונקציה מסתיימת
    }
    next(); // גם כאן הפונקציה מסתיימת
  }
);


// Health check endpoint
app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Server is running",
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || "development",
  });
});

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/participants", participantRoutes);
app.use("/api/events", eventRoutes);
app.use("/api/entries", entryRoutes);
app.use("/api/users", userRoutes);
app.use("/api/logs", logRoutes);
app.use("/api/statistics", statisticsRoutes);
app.use("/api/recommendations", recommendationRoutes);
app.use("/.well-known", wellKnownRoutes);
app.use("/oauth", oauthRoutes);
app.use("/mcp", mcpRoutes);

// 404 handler
app.use("*", (req, res) => {
  res.status(404).json({
    success: false,
    error: "Endpoint not found",
  });
});

// Global error handler
app.use(
  (
    error: any,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    console.error("Global error handler:", error);

    if (
      error?.type === "entity.parse.failed" ||
      (error instanceof SyntaxError && "body" in error)
    ) {
      res.status(400).json({
        success: false,
        error: "פורמט הנתונים (JSON) שנשלח אינו תקין",
      });
      return;
    }

    res.status(error.status || 500).json({
      success: false,
      error: error.message || "שגיאה פנימית בשרת",
    });
  }
);

// Start server
const startServer = async () => {
  try {
    // Connect to database
    await connectDB();
    await bootstrapSuperAdmin();
    //await seedUsers();

    // Start listening
    if (
      process.env.NODE_ENV === "production" &&
      !process.env.MCP_PUBLIC_URL &&
      !process.env.OAUTH_ISSUER_URL
    ) {
      console.warn(
        "⚠️ MCP_PUBLIC_URL / OAUTH_ISSUER_URL is not set in production; OAuth metadata will fall back to the request Host header."
      );
    }

    app.listen(PORT, () => {
      console.log(`🚀 Server is running on port ${PORT}`);
      console.log(`📊 Environment: ${process.env.NODE_ENV || "development"}`);
      console.log(`🔗 Health check: http://localhost:${PORT}/health`);
      console.log(`📚 API Documentation: http://localhost:${PORT}/api`);
    });
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
};

if (process.env.NODE_ENV !== "test") {
  // Handle unhandled promise rejections
  process.on("unhandledRejection", (err: any) => {
    console.error("Unhandled Promise Rejection:", err);
    process.exit(1);
  });

  // Handle uncaught exceptions
  process.on("uncaughtException", (err: any) => {
    console.error("Uncaught Exception:", err);
    process.exit(1);
  });

  startServer();
}

export default app;
