import { z } from 'zod';

export const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(60, 'Name must be at most 60 characters'),
  email: z.string().trim().email('Please provide a valid email address').max(120).transform((v) => v.toLowerCase()),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100, 'Password is too long')
});

export const loginSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address').transform((v) => v.toLowerCase()),
  password: z.string().min(1, 'Password is required').max(100)
});

export const predictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)], {
    errorMap: () => ({ message: 'Innings must be 1 or 2' })
  }),
  over: z.number().int('Over must be an integer').min(1, 'Over must be at least 1').max(20, 'Over cannot exceed 20'),
  bucket: z.enum(['0-5', '6-10', '11+'], {
    errorMap: () => ({ message: 'Bucket must be one of: 0-5, 6-10, 11+' })
  })
});

export const chatMessageSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty')
    .max(300, 'Message must be 300 characters or fewer')
});

export const askQuestionSchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, 'Question must be at least 2 characters')
    .max(400, 'Question must be 400 characters or fewer')
});

export const simulateActionSchema = z
  .object({
    action: z.enum(['tick', 'start', 'pause', 'reset']).optional().default('tick')
  })
  .optional()
  .default({ action: 'tick' });

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PredictionInput = z.infer<typeof predictionSchema>;
export type ChatMessageInput = z.infer<typeof chatMessageSchema>;
export type AskQuestionInput = z.infer<typeof askQuestionSchema>;
export type SimulateActionInput = z.infer<typeof simulateActionSchema>;
