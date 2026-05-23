import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, publicProcedure, protectedProcedure } from "../../trpc";
import { generatePath } from "../../utils/path-generator";
import { authService } from "@repo/services/auth";
import { emailService } from "@repo/services/email";
import { signUpSchema, signInSchema } from "@repo/validators/auth";

const TAGS = ["Auth"];
const getPath = generatePath("/auth");

export const authRouter = router({
  signUp: publicProcedure
    .meta({ openapi: { method: "POST", path: getPath("/sign-up"), tags: TAGS } })
    .input(signUpSchema)
    .output(z.object({
      token: z.string(),
      expiresAt: z.date(),
      user: z.object({ id: z.string(), fullName: z.string(), email: z.string(), role: z.string() }),
    }))
    .mutation(async ({ input }) => {
      try {
        const result = await authService.signUp(input);
        emailService.sendWelcomeEmail(result.user.email, result.user.fullName).catch(() => {});
        return result;
      } catch (err) {
        if ((err as Error).message === "EMAIL_ALREADY_EXISTS") {
          throw new TRPCError({ code: "CONFLICT", message: "An account with this email already exists." });
        }
        throw err;
      }
    }),

  signIn: publicProcedure
    .meta({ openapi: { method: "POST", path: getPath("/sign-in"), tags: TAGS } })
    .input(signInSchema)
    .output(z.object({
      token: z.string(),
      expiresAt: z.date(),
      user: z.object({ id: z.string(), fullName: z.string(), email: z.string(), role: z.string() }),
    }))
    .mutation(async ({ input, ctx }) => {
      try {
        const ipAddress = (ctx.req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? ctx.req.socket.remoteAddress;
        const userAgent = ctx.req.headers["user-agent"];
        return await authService.signIn(input, { ipAddress, userAgent });
      } catch (err) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid email or password." });
      }
    }),

  signOut: protectedProcedure
    .meta({ openapi: { method: "POST", path: getPath("/sign-out"), tags: TAGS } })
    .input(z.undefined())
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx }) => {
      const token = ctx.req.headers.authorization?.slice(7) ?? "";
      await authService.signOut(token);
      return { success: true };
    }),

  me: protectedProcedure
    .meta({ openapi: { method: "GET", path: getPath("/me"), tags: TAGS } })
    .input(z.undefined())
    .output(z.object({
      id: z.string(), fullName: z.string(), email: z.string(),
      emailVerified: z.boolean().nullable(), profileImageUrl: z.string().nullable(),
      role: z.string(), createdAt: z.date().nullable(),
    }))
    .query(({ ctx }) => ctx.user!),
});
