import { Router } from 'express';
import {
  login,
  googleLogin,
  googleLoginRedirect,
  exchangeGoogleLoginCode,
  getProfile,
  changePassword,
  forgotPassword,
  resetPassword,
} from '../controllers/authController';
import { authenticateToken } from '../middleware/auth';

const router = Router();

// Public routes
router.post('/login', login);
router.post('/google-login', googleLogin);
router.post('/google-redirect', googleLoginRedirect);
router.post('/google-exchange', exchangeGoogleLoginCode);
router.post('/forgot-password', forgotPassword);
router.post('/reset-password/:token', resetPassword);

// Protected routes
router.get('/profile', authenticateToken, getProfile);
router.post('/change-password', authenticateToken, changePassword);

export default router; 