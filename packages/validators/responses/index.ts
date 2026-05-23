import { z } from "zod";
import { paginationSchema } from "../shared";

export const answerSchema = z.object({
  fieldId: z.string().uuid(),
  value: z.string().optional(),
  valueArray: z.array(z.string()).optional(),
});

export const submitResponseSchema = z.object({
  formId: z.string().uuid(),
  answers: z.array(answerSchema).min(1),
  respondentEmail: z.string().email().optional(),
  respondentName: z.string().max(200).optional(),
  completionTimeSeconds: z.number().int().positive().optional(),
});

export const listResponsesSchema = paginationSchema.extend({
  formId: z.string().uuid(),
  status: z.enum(["in_progress", "completed", "spam"]).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  search: z.string().optional(),
});

export type SubmitResponseInput = z.infer<typeof submitResponseSchema>;
export type ListResponsesInput = z.infer<typeof listResponsesSchema>;
