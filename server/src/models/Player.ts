import mongoose, { Schema, type Document } from 'mongoose';

export interface PlayerDocument extends Document {
  playerId: string;
  teamId: string;
  name: string;
  role: 'batter' | 'bowler' | 'allrounder' | 'keeper';
}

const playerSchema = new Schema<PlayerDocument>(
  {
    playerId: { type: String, required: true, unique: true, index: true },
    teamId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ['batter', 'bowler', 'allrounder', 'keeper'], required: true }
  },
  { timestamps: false }
);

export const PlayerModel = mongoose.model<PlayerDocument>('Player', playerSchema);
