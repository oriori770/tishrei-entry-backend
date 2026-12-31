import mongoose, { Schema, Document } from 'mongoose';
import { Entry } from '../types';

export interface EntryDocument extends Document {
  tenantId: mongoose.Types.ObjectId;
  participantId: mongoose.Types.ObjectId;
  eventId: mongoose.Types.ObjectId;
  scannerId: mongoose.Types.ObjectId;
  entryTime: Date;
  method: 'barcode' | 'manual';
  createdAt: Date;
  updatedAt: Date;
}

const entrySchema = new Schema<EntryDocument>({
  tenantId: {
    type: Schema.Types.ObjectId,
    ref: 'Tenant',
    required: [true, 'מזהה ארגון הוא שדה חובה']
  },
  participantId: {
    type: Schema.Types.ObjectId,
    ref: 'Participant',
    required: [true, 'מזהה משתתף הוא שדה חובה']
  },
  eventId: {
    type: Schema.Types.ObjectId,
    ref: 'Event',
    required: [true, 'מזהה אירוע הוא שדה חובה']
  },
  scannerId: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'מזהה סורק הוא שדה חובה']
  },
  entryTime: {
    type: Date,
    default: Date.now,
    required: [true, 'זמן כניסה הוא שדה חובה']
  },
  method: {
    type: String,
    enum: ['barcode', 'manual'],
    default: 'barcode',
    required: [true, 'שיטת כניסה היא שדה חובה']
  }
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Indexes for better performance and per-tenant isolation
entrySchema.index({ tenantId: 1, participantId: 1 });
entrySchema.index({ tenantId: 1, eventId: 1 });
entrySchema.index({ tenantId: 1, eventId: 1, entryTime: 1 });
entrySchema.index({ tenantId: 1, scannerId: 1 });
entrySchema.index({ tenantId: 1, entryTime: 1 });

// Ensure unique participant per event within tenant
entrySchema.index(
  { tenantId: 1, participantId: 1, eventId: 1 },
  { unique: true }
);

// Virtual for formatted entry time
entrySchema.virtual('formattedEntryTime').get(function() {
  return this.entryTime.toLocaleString('he-IL');
});

// Pre-save middleware to check for duplicate entries
entrySchema.pre('save', async function () {
  if (!this.isNew) return;

  const existingEntry = await mongoose.model('Entry').findOne({
    tenantId: this.tenantId,
    participantId: this.participantId,
    eventId: this.eventId
  });

  if (existingEntry) {
    throw new Error('משתתף זה כבר נכנס לאירוע זה');
  }
});

export const EntryModel = mongoose.model<EntryDocument>('Entry', entrySchema); 