import mongoose, { Schema, Document } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';

export interface Participant {
  tenantId: mongoose.Types.ObjectId;
  name: string;
  family: string;
  barcode: string;
  phone: string;
  city?: string;
  groupType: string;
  isApproved: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
export interface ParticipantDocument extends Participant, Document {
  fullName: string;
}

const participantSchema = new Schema<ParticipantDocument>({
  tenantId: {
    type: Schema.Types.ObjectId,
    ref: 'Tenant',
    required: [true, 'מזהה ארגון הוא שדה חובה']
  },
  name: {
    type: String,
    required: [true, 'שם הוא שדה חובה'],
    trim: true
  },
  family: {
    type: String,
    required: [true, 'שם משפחה הוא שדה חובה'],
    trim: true
  },
  barcode: {
    type: String,
    unique: true,
    trim: true
  },
  phone: {
    type: String,
    required: [true, 'טלפון הוא שדה חובה'],
    trim: true
  },
  city: {
    type: String,
    trim: true
  },
  groupType: {
    type: String,
    required: [true, 'סוג קבוצה הוא שדה חובה'],
    trim: true
  },
  isApproved: {
    type: Boolean,
    default: false
  }
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Indexes for better performance and per-tenant uniqueness
participantSchema.index({ tenantId: 1, phone: 1 }, { unique: true });
participantSchema.index({ tenantId: 1, isApproved: 1 });
participantSchema.index({ tenantId: 1, groupType: 1 });

// Virtual for full name
participantSchema.virtual('fullName').get(function() {
  return `${this.name} ${this.family}`;
});

participantSchema.pre('save', function () {
  if (!this.barcode) {
    this.barcode = uuidv4();
  }
});

export const ParticipantModel = mongoose.model<ParticipantDocument>('Participant', participantSchema); 