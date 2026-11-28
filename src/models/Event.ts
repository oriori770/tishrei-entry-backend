import mongoose, { Schema, Document } from 'mongoose';
import { Event } from '../types';

export interface EventDocument extends Document {
  name: string;
  date: Date;
  description?: string;
  isActive: boolean;
  group_id?: string;
  category?: string;
  time_bucket?: string;
  categorySource?: 'manual' | 'ai';
  createdAt?: Date;
  updatedAt?: Date;
  formattedDate?: string;
  isPast?: boolean;
  isToday?: boolean;
}

const eventSchema = new Schema<EventDocument>({
  name: {
    type: String,
    required: [true, 'שם האירוע הוא שדה חובה'],
    trim: true
  },
  date: {
    type: Date,
    required: [true, 'תאריך האירוע הוא שדה חובה']
  },
  description: {
    type: String,
    trim: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  group_id: {
    type: String,
    trim: true
  },
  category: {
    type: String,
    trim: true
  },
  time_bucket: {
    type: String,
    trim: true
  },
  categorySource: {
    type: String,
    enum: ['manual', 'ai']
  }
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Indexes
eventSchema.index({ date: 1 });
eventSchema.index({ isActive: 1 });
eventSchema.index({ name: 1 });

// Virtual for formatted date
eventSchema.virtual('formattedDate').get(function() {
  return this.date.toLocaleDateString('he-IL');
});

// Virtual for checking if event is in the past
eventSchema.virtual('isPast').get(function() {
  return this.date < new Date();
});

// Virtual for checking if event is today
eventSchema.virtual('isToday').get(function() {
  const today = new Date();
  const eventDate = new Date(this.date);
  return eventDate.toDateString() === today.toDateString();
});

export const EventModel = mongoose.model<EventDocument>('Event', eventSchema); 