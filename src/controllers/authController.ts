import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { UserModel } from '../models/User';
import { TenantModel } from '../models/Tenant';
import {
  GoogleLoginCodeModel,
  hashGoogleLoginCode,
} from '../models/GoogleLoginCode';
import { LoginRequest, LoginResponse, ApiResponse, UserRole } from '../types';
import { sendEmail } from '../services/emailService';
import { getFrontendUrl } from '../utils/mcpUrl';

const GOOGLE_LOGIN_CODE_TTL_MS = 60 * 1000; // 60 seconds

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const getCookieValue = (
  cookieHeader: string | undefined,
  name: string
): string | null => {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === name) {
      const rawVal = pair.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
};

const timingSafeStringEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const signUserJwt = (user: any): string =>
  jwt.sign(
    {
      userId: user._id,
      role: user.role,
      tenantId: user.tenantId ? user.tenantId.toString() : null,
    },
    process.env.JWT_SECRET || 'fallback-secret',
    { expiresIn: process.env.JWT_EXPIRES_IN || '24h' } as any
  );

const resolveUserTenant = async (user: any): Promise<{ tenant: any | null; error?: string }> => {
  if (user.role === UserRole.SuperAdmin) {
    const tenant = user.tenantId
      ? await TenantModel.findById(user.tenantId)
      : await TenantModel.findOne({ isActive: true }).sort({ createdAt: 1 });
    return { tenant: tenant ? tenant.toObject() : null };
  }

  if (!user.tenantId) {
    return { tenant: null, error: 'המשתמש אינו משויך לארגון. אנא צור קשר עם מנהל המערכת.' };
  }

  const tenant = await TenantModel.findById(user.tenantId);
  if (!tenant || !tenant.isActive) {
    return { tenant: null, error: 'הארגון שלך מושבת כרגע. אנא צור קשר עם מנהל המערכת.' };
  }

  return { tenant: tenant.toObject() };
};

const sanitizeUser = (user: any): any => {
  const userResponse = user.toObject() as any;
  delete userResponse.password;
  return userResponse;
};

async function verifyGoogleToken(token: string) {
  const ticket = await googleClient.verifyIdToken({
      idToken: token,
      audience: process.env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  return payload;
}

export const googleLogin = async (req: Request, res: Response): Promise<void> => {
  try {
    const { credential } = req.body;

    if (!credential) {
      res.status(400).json({
        success: false,
        error: 'נדרש token של גוגל'
      });
      return;
    }

    const googleUser = await verifyGoogleToken(credential);

    if (!googleUser || !googleUser.email || googleUser.email_verified === false) {
      res.status(401).json({
        success: false,
        error: 'התחברות באמצעות גוגל נכשלה'
      });
      return;
    }

    const email = googleUser.email.toLowerCase();

    // Find the user in the database by email
    const user = await UserModel.findOne({ email });

    if (!user) {
       res.status(401).json({
         success: false,
         error: 'משתמש לא נמצא במערכת. אנא צור קשר עם מנהל המערכת.'
       });
       return;
    }

    // Check if user is active
    if (!user.isActive) {
      res.status(401).json({
        success: false,
        error: 'המשתמש לא פעיל'
      });
      return;
    }

    const { tenant, error: tenantError } = await resolveUserTenant(user);
    if (tenantError) {
      res.status(403).json({
        success: false,
        error: tenantError
      });
      return;
    }

    // Generate JWT token
    const token = signUserJwt(user);

    // Remove password from response
    const userResponse = sanitizeUser(user);

    const response: ApiResponse<LoginResponse> = {
      success: true,
      data: {
        token,
        user: userResponse,
        tenant
      },
      message: 'התחברות הצליחה'
    };

    res.status(200).json(response);
  } catch (error) {
    console.error('Google login error:', error);
    res.status(401).json({
      success: false,
      error: 'התחברות באמצעות גוגל נכשלה'
    });
  }
};

// POST /api/auth/google-redirect — Google Identity Services redirect mode callback (form POST)
export const googleLoginRedirect = async (
  req: Request,
  res: Response
): Promise<void> => {
  const frontendUrl = getFrontendUrl();
  const redirectWithError = (message: string): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const target = new URL(`${frontendUrl}/login`);
    target.searchParams.set('google_error', message);
    res.redirect(302, target.toString());
  };

  try {
    // Double-submit CSRF cookie check required by Google Identity Services redirect mode
    const csrfCookie = getCookieValue(req.headers.cookie, 'g_csrf_token');
    const csrfBody =
      typeof req.body?.g_csrf_token === 'string' ? req.body.g_csrf_token.trim() : '';

    if (!csrfCookie || !csrfBody || !timingSafeStringEqual(csrfCookie, csrfBody)) {
      redirectWithError('אימות האבטחה של גוגל נכשל. אנא נסי שוב.');
      return;
    }

    const credential =
      typeof req.body?.credential === 'string' ? req.body.credential.trim() : '';
    if (!credential) {
      redirectWithError('נדרש token של גוגל');
      return;
    }

    const googleUser = await verifyGoogleToken(credential);
    if (!googleUser || !googleUser.email || googleUser.email_verified === false) {
      redirectWithError('התחברות באמצעות גוגל נכשלה');
      return;
    }

    const email = googleUser.email.toLowerCase();
    const user = await UserModel.findOne({ email });
    if (!user) {
      redirectWithError('משתמש לא נמצא במערכת. אנא צור קשר עם מנהל המערכת.');
      return;
    }

    if (!user.isActive) {
      redirectWithError('המשתמש לא פעיל');
      return;
    }

    const rawCode = crypto.randomBytes(32).toString('hex');
    await GoogleLoginCodeModel.create({
      codeHash: hashGoogleLoginCode(rawCode),
      userId: user._id,
      expiresAt: new Date(Date.now() + GOOGLE_LOGIN_CODE_TTL_MS),
    });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const target = new URL(`${frontendUrl}/login`);
    target.searchParams.set('google_code', rawCode);
    res.redirect(302, target.toString());
  } catch (error) {
    console.error('Google redirect login error:', error);
    redirectWithError('התחברות באמצעות גוגל נכשלה');
  }
};

// POST /api/auth/google-exchange — exchanges short-lived single-use google_code for JWT
export const exchangeGoogleLoginCode = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');

    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!code) {
      res.status(400).json({
        success: false,
        error: 'קוד התחברות חסר',
      });
      return;
    }

    const codeDoc = await GoogleLoginCodeModel.findOneAndUpdate(
      {
        codeHash: hashGoogleLoginCode(code),
        usedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { $set: { usedAt: new Date() } },
      { returnDocument: 'after' }
    );

    if (!codeDoc) {
      res.status(401).json({
        success: false,
        error: 'קוד ההתחברות אינו תקין או שפג תוקפו. אנא נסי שוב.',
      });
      return;
    }

    const user = await UserModel.findById(codeDoc.userId);
    if (!user || !user.isActive) {
      res.status(401).json({
        success: false,
        error: 'משתמש לא נמצא או לא פעיל',
      });
      return;
    }

    const { tenant, error: tenantError } = await resolveUserTenant(user);
    if (tenantError) {
      res.status(403).json({
        success: false,
        error: tenantError,
      });
      return;
    }

    const token = signUserJwt(user);
    const userResponse = sanitizeUser(user);

    const response: ApiResponse<LoginResponse> = {
      success: true,
      data: {
        token,
        user: userResponse,
        tenant,
      },
      message: 'התחברות הצליחה',
    };

    res.status(200).json(response);
  } catch (error) {
    console.error('Google code exchange error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת',
    });
  }
};

export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password }: LoginRequest = req.body;
    
    // Validate input
    if (!username || !password) {
      res.status(400).json({
        success: false,
        error: 'שם משתמש וסיסמה נדרשים'
      });
      return;
    }

    // Find user
    const user = await UserModel.findOne({ username: username.toLowerCase() });
    if (!user) {
      res.status(401).json({
        success: false,
        error: 'שם משתמש או סיסמה שגויים'
      });
      return;
    }

    // Check if user is active
    if (!user.isActive) {
      res.status(401).json({
        success: false,
        error: 'המשתמש לא פעיל'
      });
      return;
    }

    // Verify password
    let isPasswordValid = await user.comparePassword(password);

    // If SuperAdmin and password matches SUPER_ADMIN_PASSWORD from ENV, allow login and sync hash
    if (!isPasswordValid && user.role === UserRole.SuperAdmin && process.env.SUPER_ADMIN_PASSWORD) {
      if (password === process.env.SUPER_ADMIN_PASSWORD) {
        isPasswordValid = true;
        user.password = password;
        await user.save();
      }
    }

    if (!isPasswordValid) {
      res.status(401).json({
        success: false,
        error: 'שם משתמש או סיסמה שגויים'
      });
      return;
    }

    const { tenant, error: tenantError } = await resolveUserTenant(user);
    if (tenantError) {
      res.status(403).json({
        success: false,
        error: tenantError
      });
      return;
    }

    // Generate JWT token
    const token = signUserJwt(user);

    // Remove password from response
    const userResponse = sanitizeUser(user);

    const response: ApiResponse<LoginResponse> = {
      success: true,
      data: {
        token,
        user: userResponse,
        tenant
      },
      message: 'התחברות הצליחה'
    };

    res.status(200).json(response);
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
};

export const forgotPassword = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email } = req.body;

    if (!email) {
      res.status(400).json({ success: false, error: 'אנא ספק כתובת אימייל' });
      return;
    }

    const user = await UserModel.findOne({ email: email.toLowerCase() });

    if (!user) {
      res.status(404).json({ success: false, error: 'לא נמצא משתמש עם כתובת אימייל זו' });
      return;
    }

    // Generate reset token
    const resetToken = crypto.randomBytes(32).toString('hex');

    // Hash token to store in DB
    const resetPasswordToken = crypto.createHash('sha256').update(resetToken).digest('hex');

    // Token expires in 1 hour
    const resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000);

    user.resetPasswordToken = resetPasswordToken;
    user.resetPasswordExpires = resetPasswordExpires;
    await user.save();

    // Create reset url (this should point to your frontend)
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:8080';
    const resetUrl = `${frontendUrl}/reset-password/${resetToken}`;

    const message = `
      <h1>איפוס סיסמה</h1>
      <p>ביקשת לאפס את הסיסמה שלך.</p>
      <p>אנא לחץ על הקישור הבא כדי לאפס את הסיסמה (תקף לשעה אחת):</p>
      <a href="${resetUrl}" target="_blank">${resetUrl}</a>
      <p>אם לא ביקשת זאת, אנא התעלם מהודעה זו.</p>
    `;

    try {
      const emailSent = await sendEmail({
        to: user.email!,
        subject: 'איפוס סיסמה - מערכת ניהול כניסות',
        html: message,
      });

      if (!emailSent) {
        throw new Error('שגיאה בשליחת האימייל');
      }

      res.status(200).json({ success: true, message: 'אימייל לאיפוס סיסמה נשלח בהצלחה' });
    } catch (emailError) {
      user.resetPasswordToken = undefined;
      user.resetPasswordExpires = undefined;
      await user.save();

      console.error('Error sending password reset email:', emailError);
      res.status(500).json({ success: false, error: 'לא ניתן לשלוח אימייל. נסה שוב מאוחר יותר.' });
    }
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

export const resetPassword = async (req: Request, res: Response): Promise<void> => {
  try {
    const { token } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || newPassword.length < 6) {
      res.status(400).json({ success: false, error: 'סיסמה חדשה חייבת להיות לפחות 6 תווים' });
      return;
    }

    // Hash token to compare with DB
    const resetPasswordToken = crypto.createHash('sha256').update(token).digest('hex');

    const user = await UserModel.findOne({
      resetPasswordToken,
      resetPasswordExpires: { $gt: new Date() } // Check if token hasn't expired
    });

    if (!user) {
      res.status(400).json({ success: false, error: 'פג תוקפו של האסימון או שהוא אינו חוקי' });
      return;
    }

    // Update password
    user.password = newPassword;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    res.status(200).json({ success: true, message: 'סיסמה שונתה בהצלחה' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

export const getProfile = async (req: any, res: Response): Promise<void> => {
  try {
    const user = await UserModel.findById(req.user._id).select('-password');
    
    if (!user) {
      res.status(404).json({
        success: false,
        error: 'משתמש לא נמצא'
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: user,
      message: 'פרופיל משתמש'
    });
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
};

export const changePassword = async (req: any, res: Response): Promise<void> => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      res.status(400).json({
        success: false,
        error: 'סיסמה נוכחית וסיסמה חדשה נדרשות'
      });
      return;
    }

    if (newPassword.length < 6) {
      res.status(400).json({
        success: false,
        error: 'סיסמה חדשה חייבת להיות לפחות 6 תווים'
      });
      return;
    }

    const user = await UserModel.findById(req.user._id);
    if (!user) {
      res.status(404).json({
        success: false,
        error: 'משתמש לא נמצא'
      });
      return;
    }

    // Verify current password
    const isCurrentPasswordValid = await user.comparePassword(currentPassword);
    if (!isCurrentPasswordValid) {
      res.status(400).json({
        success: false,
        error: 'סיסמה נוכחית שגויה'
      });
      return;
    }

    // Update password
    user.password = newPassword;
    await user.save();

    res.status(200).json({
      success: true,
      message: 'סיסמה שונתה בהצלחה'
    });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
}; 