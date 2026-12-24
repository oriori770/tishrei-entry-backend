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
import mcpTokenRoutes from "./routes/mcpTokens";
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
app.use(helmet());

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
const allowedOrigins = [
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:6274",
  "http://127.0.0.1:6274",
  "https://tishrei-entry-guardian.vercel.app",
];

// הגדרת CORS
const corsOptions = {
  origin: function (origin: string | undefined, callback: any) {
    if (!origin) return callback(null, true); // בקשות שלא מדפדפן (Postman, curl, MCP clients)
    const isVercelPreview =
      /^https:\/\/tishrei-entry-guardian-.*\.vercel\.app$/.test(origin);
    if (allowedOrigins.includes(origin) || isVercelPreview)
      return callback(null, true);
    return callback(new Error("Not allowed by CORS"));
  },
  credentials: false,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "Accept",
    "Mcp-Session-Id",
    "MCP-Protocol-Version",
    "Last-Event-ID",
  ],
  exposedHeaders: ["Mcp-Session-Id"],
  preflightContinue: false, // לא להמשיך ל־route אחרי OPTIONS
  optionsSuccessStatus: 204, // סטטוס נכון ל־preflight
};

// הוספת ה‑middleware ל‑CORS לכל הבקשות
app.use(cors(corsOptions));

// טיפול אוטומטי בכל בקשות OPTIONS לכל הנתיבים
app.options("*", cors(corsOptions));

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
app.use("/api/mcp-tokens", mcpTokenRoutes);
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
