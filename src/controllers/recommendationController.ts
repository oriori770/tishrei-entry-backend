import { Request, Response } from 'express';
import mongoose from 'mongoose';
import {
  recommendationClient,
  RecommendationServiceError,
} from '../services/recommendationClient';

const handleRecommendationError = (res: Response, error: unknown): void => {
  if (error instanceof RecommendationServiceError) {
    if (error.isUnavailable) {
      res.status(503).json({
        success: false,
        error: 'שירות ההמלצות אינו זמין כרגע, נסה שוב בעוד מספר שניות',
      });
      return;
    }

    // Never forward 401 from internal service so the browser session is not logged out
    if (error.status === 401 || error.status === 403) {
      res.status(502).json({
        success: false,
        error: 'שגיאת אימות מול שירות ההמלצות הפנימי',
      });
      return;
    }

    if (error.status === 404) {
      res.status(404).json({
        success: false,
        error: 'האירוע לא נמצא',
      });
      return;
    }

    if (error.status === 400 || error.status === 422) {
      res.status(400).json({
        success: false,
        error: error.message || 'פרמטרים לא תקינים',
      });
      return;
    }
  }

  console.error('Recommendation proxy error:', error);
  res.status(503).json({
    success: false,
    error: 'שגיאה בתקשורת עם שירות ההמלצות',
  });
};

export const getCategories = async (req: Request, res: Response): Promise<void> => {
  try {
    const groupId =
      typeof req.query.group_id === 'string' && req.query.group_id.trim()
        ? req.query.group_id.trim()
        : 'default';
    const categories = await recommendationClient.getCategories(groupId);
    res.status(200).json({
      success: true,
      data: categories,
    });
  } catch (error) {
    handleRecommendationError(res, error);
  }
};

export const getEventRecommendations = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { eventId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(eventId)) {
      res.status(400).json({
        success: false,
        error: 'מזהה אירוע לא תקין',
      });
      return;
    }

    const rawTopK = req.query.top_k ?? req.body?.top_k;
    const topK = rawTopK !== undefined ? Number(rawTopK) : undefined;
    if (topK !== undefined && (!Number.isInteger(topK) || topK < 1 || topK > 50)) {
      res.status(400).json({
        success: false,
        error: 'top_k חייב להיות מספר שלם בין 1 ל-50',
      });
      return;
    }

    const rawGroupType = req.query.group_type ?? req.body?.group_type;
    const groupType =
      typeof rawGroupType === 'string' && rawGroupType.trim()
        ? rawGroupType.trim()
        : undefined;

    const rawExclude = req.query.exclude_checked_in ?? req.body?.exclude_checked_in;
    const excludeCheckedIn =
      rawExclude !== undefined
        ? rawExclude === true || rawExclude === 'true'
        : undefined;

    const recommendations = await recommendationClient.getEventRecommendations(
      eventId,
      {
        top_k: topK,
        group_type: groupType,
        exclude_checked_in: excludeCheckedIn,
      },
      req.headers.authorization
    );

    res.status(200).json({
      success: true,
      data: recommendations,
    });
  } catch (error) {
    console.log(error);
    handleRecommendationError(res, error);
  }
};

export const classifyEvent = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { eventId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(eventId)) {
      res.status(400).json({
        success: false,
        error: 'מזהה אירוע לא תקין',
      });
      return;
    }

    const force = req.query.force === 'true' || req.body?.force === true;
    const result = await recommendationClient.classifyEventStrict(eventId, force);

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleRecommendationError(res, error);
  }
};

export const triggerBackfill = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const groupId =
      typeof req.query.group_id === 'string' && req.query.group_id.trim()
        ? req.query.group_id.trim()
        : undefined;

    const result = await recommendationClient.triggerBackfill(
      groupId,
      req.headers.authorization
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleRecommendationError(res, error);
  }
};
