import { Response } from 'express';
import { ParticipantModel } from '../models/Participant';
import { ApiResponse, PaginationParams, PaginatedResponse } from '../types';
import { TenantRequest } from '../middleware/tenant';

export const getAllParticipantsWithPaginationAndSearch = async (req: TenantRequest, res: Response): Promise<void> => {
  try {
    const { page = 1, limit = 10, sortBy = 'createdAt', sortOrder = 'desc', search, isApproved } = req.query as PaginationParams & { search?: string; isApproved?: string };

    const query: any = { tenantId: req.tenantId };
    
    if (isApproved !== undefined) {
      query.isApproved = isApproved === 'true';
    }
    
    // Search functionality
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { family: { $regex: search, $options: 'i' } },
        { barcode: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { city: { $regex: search, $options: 'i' } }
      ];
    }

    const skip = (Number(page) - 1) * Number(limit);
    const sort: any = { [sortBy]: sortOrder === 'desc' ? -1 : 1 };

    const [participants, total] = await Promise.all([
      ParticipantModel.find(query)
        .sort(sort)
        .skip(skip)
        .limit(Number(limit)),
      ParticipantModel.countDocuments(query)
    ]);

    const totalPages = Math.ceil(total / Number(limit));

    const response: ApiResponse<PaginatedResponse<any>> = {
      success: true,
      data: {
        data: participants,
        pagination: {
          page: Number(page),
          limit: Number(limit),
          total,
          totalPages
        }
      }
    };

    res.status(200).json(response);
  } catch (error) {
    console.error('Get all participants error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
};



export const getAllParticipants = async (req: TenantRequest, res: Response): Promise<void> => {
  try {
    const { sortBy = "createdAt", sortOrder = "desc", isApproved } = req.query as {
      sortBy?: string;
      sortOrder?: string;
      isApproved?: string;
    };

    const query: any = { tenantId: req.tenantId };
    if (isApproved !== undefined) {
      query.isApproved = isApproved === 'true';
    }

    const sort: any = { [sortBy]: sortOrder === "desc" ? -1 : 1 };

    // מחזיר את כולם, בלי חיפוש ובלי עמודים
    const participants = await ParticipantModel.find(query).sort(sort);

    const response: ApiResponse<any[]> = {
      success: true,
      data: participants,
    };

    res.status(200).json(response);
  } catch (error) {
    console.error("Get all participants (raw) error:", error);
    res.status(500).json({
      success: false,
      error: "שגיאה בשרת",
    });
  }
};


export const getParticipantById = async (req: TenantRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const participant = await ParticipantModel.findOne({ _id: id, tenantId: req.tenantId });

    if (!participant) {
      res.status(404).json({
        success: false,
        error: 'משתתף לא נמצא'
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: participant
    });
  } catch (error) {
    console.error('Get participant by ID error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
};
    
export const createParticipant = async (req: TenantRequest, res: Response): Promise<void> => {
  try {
    const payload: Record<string, any> = { ...req.body };
    delete payload.tenantId;

    // ניקוי כל השדות מסוג String מה-scheme
    Object.entries(ParticipantModel.schema.paths).forEach(([key, path]: [string, any]) => {
      if (path.instance === 'String' && typeof payload[key] === 'string') {
        payload[key] = payload[key].trim();
      }
    });

    // בדיקה אם כבר קיים משתתף עם אותו טלפון בארגון זה
    const existing = await ParticipantModel.findOne({
      tenantId: req.tenantId,
      phone: payload.phone,
    });
    if (existing) {
      res.status(409).json({
        success: false,
        error: `משתתף עם הטלפון "${payload.phone}" כבר קיים בארגון`
      });
      return;
    }

    // יצירת משתתף חדש משויך לארגון הפעיל
    const participant = new ParticipantModel({
      ...payload,
      tenantId: req.tenantId,
    });
    await participant.save();

    res.status(201).json({
      success: true,
      data: participant,
      message: 'משתתף נוצר בהצלחה'
    });

  } catch (error: any) {
    console.error('Create participant error:', error);

    if (error.name === 'ValidationError') {
      const errors = Object.values(error.errors).map((err: any) => err.message);
      res.status(400).json({
        success: false,
        error: errors.join(', ')
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
};

export const updateParticipant = async (req: TenantRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const updatePayload = { ...req.body };
    delete updatePayload.tenantId;

    const participant = await ParticipantModel.findOneAndUpdate(
      { _id: id, tenantId: req.tenantId },
      updatePayload,
      { returnDocument: 'after', runValidators: true }
    );

    if (!participant) {
      res.status(404).json({
        success: false,
        error: 'משתתף לא נמצא'
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: participant,
      message: 'משתתף עודכן בהצלחה'
    });
  } catch (error: any) {
    console.error('Update participant error:', error);
    
    if (error.code === 11000) {
      res.status(400).json({
        success: false,
        error: 'ברקוד או אימייל זה כבר קיים במערכת'
      });
      return;
    }

    if (error.name === 'ValidationError') {
      const errors = Object.values(error.errors).map((err: any) => err.message);
      res.status(400).json({
        success: false,
        error: errors.join(', ')
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
};

export const deleteParticipant = async (req: TenantRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const participant = await ParticipantModel.findOneAndDelete({ _id: id, tenantId: req.tenantId });

    if (!participant) {
      res.status(404).json({
        success: false,
        error: 'משתתף לא נמצא'
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: 'משתתף נמחק בהצלחה'
    });
  } catch (error) {
    console.error('Delete participant error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
};

export const getParticipantByBarcode = async (req: TenantRequest, res: Response): Promise<void> => {
  try {
    const { barcode } = req.params;
    const participant = await ParticipantModel.findOne({ tenantId: req.tenantId, barcode });

    if (!participant) {
      res.status(404).json({
        success: false,
        error: 'משתתף לא נמצא'
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: participant
    });
  } catch (error) {
    console.error('Get participant by barcode error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת'
    });
  }
}; 