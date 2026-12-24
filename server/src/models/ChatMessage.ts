import mongoose, { Schema, type Document } from 'mongoose';
import type { UserRole } from '@krikbuzz/shared';

export interface ChatMessageDocument extends Document {
  matchId: string;
  matchCycleId: string;
  userId: mongoose.Types.ObjectId;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: Date;
}

const chatMessageSchema = new Schema<ChatMessageDocument>(
  {
    matchId: { type: String, required: true, index: true },
    matchCycleId: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    userName: { type: String, required: true },
    userRole: { type: String, enum: ['fan', 'admin'], required: true, default: 'fan' },
    text: { type: String, required: true, trim: true, maxlength: 300 }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

chatMessageSchema.index({ matchId: 1, createdAt: -1 });
chatMessageSchema.index({ matchId: 1, userId: 1, createdAt: -1 });

export const ChatMessageModel = mongoose.model<ChatMessageDocument>('ChatMessage', chatMessageSchema);
