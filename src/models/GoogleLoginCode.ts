import crypto from 'crypto';
import mongoose, { Schema, Document } from 'mongoose';

export interface GoogleLoginCodeDocument extends Document {
  codeHash: string;
  userId: mongoose.Types.ObjectId;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const hashGoogleLoginCode = (rawCode: string): string => {
  return crypto.createHash('sha256').update(rawCode).digest('hex');
};

const googleLoginCodeSchema = new Schema<GoogleLoginCodeDocument>(
  {
    codeHash: {
      type: String,
      required: true,
      unique: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    usedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

googleLoginCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const GoogleLoginCodeModel = mongoose.model<GoogleLoginCodeDocument>(
  'GoogleLoginCode',
  googleLoginCodeSchema
);
