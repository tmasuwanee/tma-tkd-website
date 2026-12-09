import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { zpOverview, latestZpReports, zpFindMember, zpNotes, addZpNote, removeZpNote, confirmZpNote, NOTE_CONFIRMER } from "./zp-money";
import {
  createLead, getLeadById, getLeadByEmail, findExistingLead, mergeSubmissionIntoLead, getAllLeads, updateLeadStage, updateLeadProgram, updateLeadNotes, updateLeadTags, deleteLead,
  searchLeads,
  getAfterschoolRegistrations,
  upsertLeadFromFacebook, createLeadActivity, getLeadActivities,
  createCampRegistration, updateCampRegistrationPayment,
  getCampRegistrationByPaymentIntentId, getCampRegistrationById, getAllCampRegistrations,
  softDeleteRegistration, restoreRegistration,
  upsertStudents, getAllStudents, searchStudents, updateStudent, createStudent,
  // Lead Conductor (2026-05-19)
  pauseLeadAutomation, resumeLeadAutomation,
  scheduleSequenceTouch, listSequenceByLead, getSequenceTouchById,
  skipSequenceTouch, cancelSequenceTouch, cancelSequenceByLeadAndKey,
  overrideSequenceTouch, triggerSequenceNow,
  getDueSequenceTouches, markTouchProcessing, markTouchSent, markTouchSkipped, markTouchFailed,
  hasTouchBeenSent,
  // Lifecycle Architecture v1 (2026-05-20)
  listSequenceTemplates, getTemplate, getTemplateById, createTemplate, updateTemplate, getTemplateHistory,
  listTriggerRules, createTriggerRule, updateTriggerRule, deleteTriggerRule, routeLeadToSequence,
  recordLifecycleTransition, getLifecycleHistory, isLegalTransition,
  logAudit, listAuditLog, preSendGuard,
  // Phase 4 (2026-05-21): template rendering + sequence fan-out + dispatcher loop
  renderTemplate, enqueueSequenceForLead, fetchAndRenderForDispatch, confirmTouchDispatched,
  sendTemplateTestEmail,
  // Studio (2026-06-02)
  createStudioAsset, listStudioAssets, getStudioAssetById, updateStudioAsset, deleteStudioAsset,
  // Studio multi-tag (2026-06-04)
  setStudioAssetTags,
  // Call queue + inbound replies (2026-06-06)
  generateDailyCallQueue, listTodaysCalls, markCallOutcome, recordInboundEmailReply, getCallBoard,
  // Call log from the Retell webhook (2026-06-11)
  listCallLogs, getCallLog,
  // Automation controls / kill switch (2026-06-11)
  getAutomationControls, setAutomationControl, setAllAutomations,
  // Trial check-in (2026-06-11)
  getLeadsByStagesAndTrialDate,
  setLeadFollowUp,
  listAdminTasks, addAdminTask, updateAdminTask, deleteAdminTask,
  // Waivers / in-person sign-up (2026-06-15)
  submitWaiver, getAllWaivers, getWaiversByLead, deleteWaiver,
  // Manual calendar booking (2026-06-15)
  manualBookTrial,
  // $99 3-week trial enrollments (2026-06-15)
  createTrialEnrollment, getTrialByPaymentIntent, activateTrial, listTrialEnrollments, updateTrialStatus, updateTrialStartDate,
  linkTrialLead,
  // Camp Waivers (2026-07-21) + reader so signed camp waivers are visible (2026-08-11)
  insertCampWaiver, getCampWaivers,
  // Afterschool Roster (2026-08-04)
  getRosterStudents, addRosterStudent, updateRosterStudent, removeRosterStudent, removeRosterSchool,
  // note: sendToSlack + sendToGoogleSheets retired (see leads.submit)
  getRosterAttendance, upsertRosterAttendance,
  // One-off payments (supply fee / field trip) visibility (2026-08-11)
  insertOneOffPayment, getOneOffPayments,
  // Write-action confirm-flow (2026-08-11)
  listPendingActions,
  getPendingAction,
  // Membership engine (2026-08-12)
  listMemberships, getMembership, getMembershipByAfterschoolRegId, listMembershipCharges, getPayer, listPayers, insertPayer, updateMembership, listMembershipsByPayer,
  // Day camp (2026-08-12)
  insertDayCampSignup, markDayCampPaid, getDayCampSignupByPI, getDayCampSignups,
} from "./db";
import { dayCampTotalCents } from "@shared/dayCamp";
import { sendTelegramMessage } from "./telegram";
import { tuitionConfiguredFor, ensureStripeCustomer, createAfterschoolSubscription } from "./tuition";
import { proposeAction, confirmAction, rejectAction, undoAction } from "./action-flow";
import { createMembership, changeMembership, setMembershipDiscount, pauseMembership, resumeMembership, cancelMembership, adjustCharge, firstChargeInfo } from "./membership-ops";
import { memberList, memberOverview, memberWaivers, resolveStudentIdForMembership } from "./members";
import type { Lead } from "../drizzle/schema";
import { createWaiver } from "./db";
import { listSpecials, insertSpecial, updateSpecial } from "./db";
import { createImportBatch, completeImportBatch, insertMembershipPayment, bumpMembershipPaidThrough, listMembershipPayments, getMembershipPayment, setStudentPhoto, getStudentPhoto } from "./db";
import { createFallFestVolunteer, listFallFestVolunteers, deleteFallFestVolunteer } from "./db";
import { listHeartbeatJobs, createHeartbeatJob } from "./_core/heartbeat";
import { createCardSetupSession, chargeDueMemberships, listPayerCards, setPayerPrimaryCard, detachPayerCard } from "./membership-billing";
import { storagePut, storageGet } from "./storage";
import { sendEmailNotification, sendYhaleRegistration, sendReturningLeadNotification, sendProShopOrderNotification, sendCampRegistrationConfirmation, sendCampWaiverEmail, sendFieldTripConfirmation, sendTransportationForm, sendTrialReceipt, sendAfterschoolConfirmation, sendAfterschoolIntake, sendWaiverNotification, sendReviewedEmail, sendPaymentReceipt } from "./integrations";
import { fillTransportationPdf } from "./transportation-pdf";
import { buildAfterschoolIntakePdf } from "./afterschool-intake-pdf";
import { buildInvoicePdf } from "./invoice-pdf";
import { buildAfterschoolWaiverPdf } from "./afterschool-waiver-pdf";
import { afterschoolWaiverPlainText } from "@shared/afterschoolWaiver";
import { martialArtsAgreementPlainText } from "@shared/martialArtsAgreement";
import { buildMmaAgreementPdf } from "./mma-agreement-pdf";
import { fireLeadEvent, firePurchaseEvent } from "./meta-capi";
import { computeOrderCents, buildOrderSummary } from "../shared/christmasPricing";
import { getAdInsights, syncAdInsights } from "./facebook-ads";
import Stripe from "stripe";
import { ENV } from "./_core/env";
import {
  bakeSaleConfig, activeBakeSaleProducts, findActiveProduct, maxQuantityFor, formatCents,
  DEFAULT_MAX_QUANTITY, MAX_LINE_ITEMS, MIN_CONTRIBUTION_CENTS, MAX_CONTRIBUTION_CENTS,
  MAX_ORDER_CENTS, CONTRIBUTION_LINE_NAME,
} from "../shared/bakeSaleProducts";

function getStripe() {
  return new Stripe(ENV.tmaStripeSecretKey);
}

// Short order number for the bake-sale table. Staff read this aloud off a phone
// screen, so the alphabet drops O/0/I/1 to kill the "is that a one or an L"
// problem. 6 chars of this alphabet is ~1 in a billion, plenty for one event.
function randomOrderId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

// Stripe redirects the customer back to whatever success_url we hand it, so the
// origin must never come from an untrusted field. Anything not on the allowlist
// falls back to the production site.
const ALLOWED_ORIGINS = [
  "https://tmatkd.com",
  "https://www.tmatkd.com",
  "http://localhost:3000",
  "http://localhost:5173",
];
function allowedOrigin(...candidates: (string | undefined)[]): string {
  for (const c of candidates) {
    if (c && ALLOWED_ORIGINS.includes(c.replace(/\/$/, ""))) return c.replace(/\/$/, "");
  }
  return "https://tmatkd.com";
}

// Identity disposition for the roster import: given existing memberships, classify
// a student as a true "duplicate" (name + a matching email or phone), a name-only
// collision that "review"s (same name, no contact match = maybe a different family),
// or "none" (safe to create). Never drops a real person on name alone.
function membershipDisposition(memberships: { studentName: string; email: string | null; phone: string | null }[]) {
  const normName = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const normEmail = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
  const normPhone = (s: string | null | undefined) => (s ?? "").replace(/[^0-9]/g, "");
  const byName = new Map<string, { email: string; phone: string }[]>();
  for (const m of memberships) {
    const n = normName(m.studentName); if (!n) continue;
    if (!byName.has(n)) byName.set(n, []);
    byName.get(n)!.push({ email: normEmail(m.email), phone: normPhone(m.phone) });
  }
  return (name: string | null | undefined, email?: string | null, phone?: string | null): "none" | "duplicate" | "review" => {
    const existing = byName.get(normName(name)); if (!existing) return "none";
    const e = normEmail(email), p = normPhone(phone);
    return existing.some(x => (e && x.email === e) || (p && x.phone === p)) ? "duplicate" : "review";
  };
}

// Build an admin dashboard link with the one-tap login key appended (when set), so
// Telegram links open the dashboard without a password. Mirrors the 8am cron's DASH_KEY.
function adminLink(path: string): string {
  const key = process.env.ADMIN_MAGIC_KEY;
  return `https://tmatkd.com${path}${key ? `?key=${key}` : ""}`;
}

// ─── n8n Webhook ─────────────────────────────────────────────────────────────
// Fires async (non-blocking) so a slow/offline n8n never delays lead submission.
// Set N8N_WEBHOOK_URL in Secrets to activate. Payload matches what n8n needs
// for Facebook Ads attribution and pipeline routing.
async function fireN8nWebhook(payload: {
  leadId: number;
  name: string;
  email: string;
  phone: string;
  programInterest: string;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  trialClassDate: string | null;
  trialClassTime: string | null;
  trialClassDay: string | null;
  timestamp: string;
}) {
  const url = ENV.n8nWebhookUrl;
  if (!url) return; // no-op until URL is configured
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000), // 8s timeout
    });
    if (!res.ok) {
      console.warn(`[n8n] Webhook responded with ${res.status}`);
    }
  } catch (err) {
    // Never throw -n8n being down must not affect lead submission
    console.warn("[n8n] Webhook fire failed (non-fatal):", err);
  }
}

// Pipeline stage labels for display
export const PIPELINE_STAGES = [
  { value: "new_lead",        label: "New Lead" },
  { value: "contacted",       label: "Contacted" },
  { value: "trial_scheduled", label: "Trial Scheduled" },
  { value: "trial_paid",      label: "Trial Paid ($30)" },
  { value: "trial_attended",  label: "Trial Attended" },
  { value: "enrolled",        label: "Enrolled" },
  { value: "lost",            label: "Lost" },
] as const;

export type PipelineStage = typeof PIPELINE_STAGES[number]["value"];

export const appRouter = router({
  system: systemRouter,

  // ─── Fall Fest Volunteers ─────────────────────────────────────────────────
  // Public sign-up (/fall-fest-volunteer) + admin-only list. submitVolunteer is
  // in PUBLIC_PATHS; listVolunteers is admin-gated by default (not allowlisted).
  fallFest: router({
    submitVolunteer: publicProcedure
      .input(z.object({
        name: z.string().min(1).max(255),
        phone: z.string().min(1).max(40),
        email: z.string().email().max(320).optional().or(z.literal("")),
        roles: z.array(z.string().max(120)).max(20).optional(),
        availability: z.string().max(120).optional(),
        donations: z.array(z.string().max(120)).max(20).optional(),
        note: z.string().max(1000).optional(),
      }))
      .mutation(async ({ input }) => {
        const id = await createFallFestVolunteer({
          name: input.name.trim(),
          phone: input.phone.trim(),
          email: input.email?.trim() || null,
          roles: input.roles?.length ? input.roles.join(", ") : null,
          availability: input.availability?.trim() || null,
          donations: input.donations?.length ? input.donations.join(", ") : null,
          note: input.note?.trim() || null,
        });
        return { ok: true, id } as const;
      }),
    listVolunteers: publicProcedure.query(async () => listFallFestVolunteers()),
    deleteVolunteer: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        await deleteFallFestVolunteer(input.id);
        return { ok: true } as const;
      }),
  }),

  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  // ─── Camp Registration ───────────────────────────────────────────────────
  camp: router({
    createRegistration: publicProcedure
      .input(z.object({
        camper1Name: z.string().min(1),
        camper1Dob: z.string().min(1),
        camper1Age: z.string().min(1),
        camper1Sex: z.string().min(1),
        camper2Name: z.string().optional(),
        camper2Dob: z.string().optional(),
        camper2Age: z.string().optional(),
        camper2Sex: z.string().optional(),
        camper3Name: z.string().optional(),
        camper3Dob: z.string().optional(),
        camper3Age: z.string().optional(),
        camper3Sex: z.string().optional(),
        parentFirstName: z.string().min(1),
        parentLastName: z.string().min(1),
        email: z.string().email(),
        phone: z.string().min(1),
        address: z.string().min(1),
        city: z.string().min(1),
        state: z.string().min(1),
        zip: z.string().min(1),
        howDidYouHear: z.string().optional(),
        programType: z.enum(["3day", "5day", "daily"]),
        numCampers: z.number().min(1).max(3),
        addFieldTrip: z.boolean(),
        addExtendedCare: z.boolean(),
        selectedWeeks: z.array(z.string()).optional().default([]),
        futureWeeks: z.array(z.string()).optional().default([]),
        amountCents: z.number().min(1),
        couponCode: z.string().optional(),
        agreedToTerms: z.boolean(),
        // 2026-06-08: Twilio CTIA-compliant SMS consent. Required true to submit.
        smsConsent: z.literal(true),
        smsConsentText: z.string().min(1),
      }))
      .mutation(async ({ input, ctx }) => {
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;
        // Server-side pricing constants (must match client)
        const VALID_COUPONS: Record<string, "earlybird"> = {
          EARLYBIRD2026: "earlybird",
          TMAEARLYBIRD: "earlybird",
        };
        const EARLY_BIRD_DEADLINE = new Date("2026-04-30T23:59:59");
        const isEarlyBird = new Date() <= EARLY_BIRD_DEADLINE;
        const couponType = input.couponCode ? VALID_COUPONS[input.couponCode.toUpperCase()] : undefined;
        const useDiscount = isEarlyBird || couponType === "earlybird";
        const PROGRAM_PRICES = {
          regular: { "3day": 199_00, "5day": 239_00, "daily": 70_00 },
          earlyBird: { "3day": 179_00, "5day": 209_00, "daily": 70_00 },
        };
        const FIELD_TRIP = 25_00;
        const EXTENDED_CARE = 25_00;
        const programPrice = useDiscount ? PROGRAM_PRICES.earlyBird[input.programType] : PROGRAM_PRICES.regular[input.programType];
        const numWeeks = input.programType === "daily" ? 1 : Math.max(input.selectedWeeks.length, 1);
        let serverAmount = programPrice * input.numCampers * numWeeks;
        if (input.addFieldTrip) serverAmount += FIELD_TRIP * input.numCampers * numWeeks;
        if (input.addExtendedCare) serverAmount += EXTENDED_CARE * numWeeks;
        // Use server-calculated amount -ignore client-provided amountCents entirely
        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.create({
          amount: serverAmount,
          currency: "usd",
          // Card only (card also surfaces Apple Pay + Google Pay in the Payment
          // Element). This removes Klarna / Affirm / Amazon Pay / Cash App that
          // Stripe's automatic payment methods would otherwise pull in.
          payment_method_types: ["card"],
          ...(input.email ? { receipt_email: input.email } : {}),
          metadata: {
            camper1Name: input.camper1Name,
            parentEmail: input.email,
            programType: input.programType,
            selectedWeeks: input.selectedWeeks.slice(0, 3).join(", "),
          },
        });

        const regResult = await createCampRegistration({
          camper1Name: input.camper1Name,
          camper1Dob: input.camper1Dob,
          camper1Age: input.camper1Age,
          camper1Sex: input.camper1Sex,
          camper2Name: input.camper2Name,
          camper2Dob: input.camper2Dob,
          camper2Age: input.camper2Age,
          camper2Sex: input.camper2Sex,
          camper3Name: input.camper3Name,
          camper3Dob: input.camper3Dob,
          camper3Age: input.camper3Age,
          camper3Sex: input.camper3Sex,
          parentFirstName: input.parentFirstName,
          parentLastName: input.parentLastName,
          email: input.email,
          phone: input.phone,
          address: input.address,
          city: input.city,
          state: input.state,
          zip: input.zip,
          howDidYouHear: input.howDidYouHear,
          programType: input.programType,
          numCampers: input.numCampers,
          addFieldTrip: input.addFieldTrip ? 1 : 0,
          addExtendedCare: input.addExtendedCare ? 1 : 0,
          anticipatedWeeks: JSON.stringify(input.selectedWeeks),
          futureWeeks: JSON.stringify(input.futureWeeks),
          firstWeek: input.selectedWeeks[0] || "",
          stripePaymentIntentId: paymentIntent.id,
          stripePaymentStatus: "pending",
          amountPaid: input.amountCents,
          agreedToTerms: input.agreedToTerms ? 1 : 0,
          smsConsent: 1,
          smsConsentAt: new Date(),
          smsConsentIp: ip ? String(ip).slice(0, 64) : null,
          smsConsentText: input.smsConsentText,
        });
        const registrationId = (regResult as unknown as { insertId?: number }[])[0]?.insertId
          ?? (regResult as unknown as { insertId?: number }).insertId
          ?? null;
        return {
          clientSecret: paymentIntent.client_secret,
          paymentIntentId: paymentIntent.id,
          registrationId: registrationId ?? undefined,
        };
      }),

    confirmPayment: publicProcedure
      .input(z.object({ paymentIntentId: z.string() }))
      .mutation(async ({ input }) => {
        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.retrieve(input.paymentIntentId);
        await updateCampRegistrationPayment(input.paymentIntentId, paymentIntent.status);

        if (paymentIntent.status === 'succeeded') {
          const registration = await getCampRegistrationByPaymentIntentId(input.paymentIntentId);
          if (registration) {
            // Staff notification first, via Telegram. This does NOT depend on
            // Resend/email deliverability, so staff are told about a paid
            // registration even if the parent's confirmation email later fails.
            void sendTelegramMessage(
              `🏕️ <b>Camp registration PAID</b>\n` +
              `${registration.parentFirstName} ${registration.parentLastName} · ${registration.camper1Name}\n` +
              `$${((registration.amountPaid ?? 0) / 100).toFixed(2)} · ${registration.programType}\n` +
              `${registration.email}\n${adminLink("/admin/camp")}`
            ).catch(() => {});

            // Parent-facing emails. If Resend fails, DON'T swallow silently:
            // alert staff on Telegram so someone can resend or follow up.
            try {
              await sendCampRegistrationConfirmation({
                parentFirstName: registration.parentFirstName,
                parentLastName: registration.parentLastName,
                parentEmail: registration.email,
                camper1Name: registration.camper1Name,
                programType: registration.programType,
                selectedWeeks: registration.anticipatedWeeks ? JSON.parse(registration.anticipatedWeeks) : [],
                amountPaid: registration.amountPaid ?? 0,
                addExtendedCare: registration.addExtendedCare === 1,
              });
              // Separate, dedicated waiver email so the required action stands out.
              await sendCampWaiverEmail({
                parentFirstName: registration.parentFirstName,
                parentEmail: registration.email,
                camper1Name: registration.camper1Name,
              });
            } catch (emailErr) {
              console.error('[confirmPayment] Failed to send confirmation/waiver email:', emailErr);
              void sendTelegramMessage(
                `⚠️ <b>Camp confirmation email FAILED to send</b>\n` +
                `${registration.parentFirstName} ${registration.parentLastName} · ${registration.email}\n` +
                `The payment went through, but the confirmation/waiver email did not. ` +
                `Resend it manually from the Camp Registrations tab.\n${adminLink("/admin/camp")}`
              ).catch(() => {});
            }
          }
        }

        return { status: paymentIntent.status };
      }),

    // Step 5: parent submits the digital waiver after payment confirmation
    submitWaiver: publicProcedure
      .input(z.object({
        registrationId: z.number().int().positive().optional(),
        camperNames: z.string().min(1),
        camperDobs: z.string().optional(),
        campWeeks: z.string().optional(),
        parentName: z.string().min(1),
        homeAddress: z.string().optional(),
        cellPhone: z.string().optional(),
        email: z.string().email().optional(),
        emergencyContactName: z.string().min(1),
        emergencyContactRelationship: z.string().optional(),
        emergencyPhone: z.string().min(1),
        authorizedPickup1: z.string().optional(),
        authorizedPickup2: z.string().optional(),
        allergies: z.string().optional(),
        medications: z.string().optional(),
        medicalConditions: z.string().optional(),
        initialsMaritalArts: z.string().min(1),
        initialsFieldTrips: z.string().min(1),
        noPhotoConsent: z.boolean(),
        signedName: z.string().min(1),
        agreedToTerms: z.boolean(),
      }))
      .mutation(async ({ input, ctx }) => {
        const ipAddress = (ctx as { req?: { headers?: { 'x-forwarded-for'?: string; 'x-real-ip'?: string } } }).req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim()
          ?? (ctx as { req?: { socket?: { remoteAddress?: string } } }).req?.socket?.remoteAddress
          ?? null;
        const waiverId = await insertCampWaiver({
          ...input,
          ipAddress,
        });
        // Staff Telegram notification
        void sendTelegramMessage(
          `📋 <b>Camp Waiver Submitted</b>\n` +
          `${input.parentName} -- ${input.camperNames}\n` +
          `Emergency: ${input.emergencyContactName} (${input.emergencyPhone})\n` +
          `Signed: ${input.signedName}\n` +
          `${adminLink("/admin/camp")}`
        ).catch(() => {});
        return { success: true, waiverId };
      }),

    // Signed camp waivers, so staff can actually see who signed. The campWaivers
    // table was previously write-only (no reader, no admin surface), so a signed
    // camp waiver only ever showed up as a one-time Telegram alert.
    listWaivers: publicProcedure.query(async () => getCampWaivers()),
  }),

  // ─── Admin (Camp Registrations) ──────────────────────────────────────────
  admin: router({
    getCampRegistrations: publicProcedure
      .query(async () => {
        const registrations = await getAllCampRegistrations();
        return registrations.map(r => ({
          isDeleted: r.isDeleted === 1,
          deletedAt: r.deletedAt,
          id: r.id,
          camper1Name: r.camper1Name,
          camper1Age: r.camper1Age ?? null,
          camper1Dob: r.camper1Dob ?? null,
          camper2Name: r.camper2Name ?? null,
          camper2Age: r.camper2Age ?? null,
          camper2Dob: r.camper2Dob ?? null,
          camper3Name: r.camper3Name ?? null,
          camper3Age: r.camper3Age ?? null,
          camper3Dob: r.camper3Dob ?? null,
          numCampers: r.numCampers,
          parentFirstName: r.parentFirstName,
          parentLastName: r.parentLastName,
          email: r.email,
          phone: r.phone,
          programType: r.programType,
          selectedWeeks: r.anticipatedWeeks ? JSON.parse(r.anticipatedWeeks) as string[] : [],
          futureWeeks: r.futureWeeks ? JSON.parse(r.futureWeeks) as string[] : [],
          addFieldTrip: r.addFieldTrip === 1,
          addExtendedCare: r.addExtendedCare === 1,
          amountPaid: r.amountPaid,
          stripePaymentStatus: r.stripePaymentStatus,
          stripePaymentIntentId: r.stripePaymentIntentId,
          createdAt: r.createdAt,
        }));
      }),

    softDeleteRegistration: publicProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await softDeleteRegistration(input.id);
        return { success: true };
      }),

    restoreRegistration: publicProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await restoreRegistration(input.id);
        return { success: true };
      }),

    // Manually (re)send the camp confirmation + waiver email for a registration.
    // Used when the automatic send failed (Resend hiccup, bounce) so staff can
    // recover without re-charging the parent. Throws on failure so the UI can
    // surface it, rather than silently swallowing like the auto path once did.
    resendCampConfirmation: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        const registration = await getCampRegistrationById(input.id);
        if (!registration) throw new Error("Registration not found.");
        if (!registration.email) throw new Error("This registration has no email on file.");
        await sendCampRegistrationConfirmation({
          parentFirstName: registration.parentFirstName,
          parentLastName: registration.parentLastName,
          parentEmail: registration.email,
          camper1Name: registration.camper1Name,
          programType: registration.programType,
          selectedWeeks: registration.anticipatedWeeks ? JSON.parse(registration.anticipatedWeeks) : [],
          amountPaid: registration.amountPaid ?? 0,
          addExtendedCare: registration.addExtendedCare === 1,
        });
        await sendCampWaiverEmail({
          parentFirstName: registration.parentFirstName,
          parentEmail: registration.email,
          camper1Name: registration.camper1Name,
        });
        return { success: true, email: registration.email };
      }),
  }),

  // ─── Leads / CRM Pipeline ────────────────────────────────────────────────
  leads: router({
    // Public: submit a new free-class inquiry
    submit: publicProcedure
      .input(z.object({
        parentName: z.string().min(1),
        kidName: z.string().min(1),
        kidAge: z.string(),
        programInterest: z.string().min(1),
        motivation: z.string().optional(),
        email: z.string().email().optional(),
        phone: z.string().min(1),
        additionalNotes: z.string().optional(),
        // UTM tracking
        utmSource: z.string().optional(),
        utmMedium: z.string().optional(),
        utmCampaign: z.string().optional(),
        utmContent: z.string().optional(),
        // Trial class scheduling
        trialClassDate: z.string().optional(),   // YYYY-MM-DD
        trialClassTime: z.string().optional(),   // e.g. "5:50 PM"
        trialClassDay: z.string().optional(),    // e.g. "Monday"
        // Tags
        tags: z.array(z.string()).optional(),
        // 2026-06-08: Twilio CTIA-compliant SMS consent. Required true to submit.
        // Required for every form except the YHALE school page (Master Jo's program, no TMA text opt-in).
        smsConsent: z.literal(true).optional(),
        smsConsentText: z.string().min(1).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        if (!(input.tags ?? []).includes("yhale_enrichment_2026") && (!input.smsConsent || !input.smsConsentText)) {
          throw new Error("SMS consent is required.");
        }
        // Snapshot the IP for consent audit trail (Twilio may request)
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;
        try {
          // Phase 1b (Lead Conductor): auto-progress stage to trial_scheduled when a booking is present.
          // Otherwise leave default 'new_lead'.
          const initialStage = input.trialClassDate ? 'trial_scheduled' as const : undefined;
          const email = input.email?.trim() || `no-email-${input.phone.replace(/\D/g, "") || "unknown"}-${Date.now()}@no-email.tma`;

          // One row per person. A second submission (for example the trial form after a
          // Facebook Instant Form) must land on the SAME lead, matched by email first and then
          // by phone, and add what is new (the trial booking) instead of being dropped or
          // creating a duplicate row. Pro shop orders keep the old email-only reuse so an order
          // never rewrites a prospect's record.
          const isProShopOrder = (input.tags ?? []).includes("proshop_order");
          // YHALE school enrichment registrations (tmatkd.com/yhale) are enrolling parents, not
          // free-class prospects, so they skip the Meta ad event and the free-class n8n follow-ups.
          const isYhale = (input.tags ?? []).includes("yhale_enrichment_2026");
          const hasRealEmail = !!input.email?.trim();
          const match = isProShopOrder
            ? (hasRealEmail ? await getLeadByEmail(email).then(l => (l ? { lead: l, matchedBy: "email" as const } : null)) : null)
            : await findExistingLead(hasRealEmail ? email : null, input.phone);
          let merged: { lead: Lead; changes: string[]; matchedBy: "email" | "phone" } | null = null;
          if (match && !isProShopOrder) {
            const r = await mergeSubmissionIntoLead(match.lead, {
              parentName: input.parentName,
              kidName: input.kidName,
              kidAge: input.kidAge,
              programInterest: input.programInterest,
              motivation: input.motivation,
              email: hasRealEmail ? email : null,
              phone: input.phone,
              additionalNotes: input.additionalNotes,
              utmSource: input.utmSource,
              utmMedium: input.utmMedium,
              utmCampaign: input.utmCampaign,
              utmContent: input.utmContent,
              trialClassDate: input.trialClassDate,
              trialClassTime: input.trialClassTime,
              trialClassDay: input.trialClassDay,
              tags: input.tags,
              smsConsentText: input.smsConsentText,
            }, match.matchedBy);
            merged = { ...r, matchedBy: match.matchedBy };
          }
          const newLeadId = match ? match.lead.id : await createLead({
            parentName: input.parentName,
            kidName: input.kidName,
            kidAge: input.kidAge,
            programInterest: input.programInterest,
            motivation: input.motivation,
            email,
            phone: input.phone,
            additionalNotes: input.additionalNotes,
            ...(initialStage ? { pipelineStage: initialStage } : {}),
            // School-flyer registrations are kept out of the call-these-leads pile and the prospect counts.
            ...(isYhale ? { recordType: "form_only" as const } : {}),
            utmSource: input.utmSource,
            utmMedium: input.utmMedium,
            utmCampaign: input.utmCampaign,
            utmContent: input.utmContent,
            trialClassDate: input.trialClassDate,
            trialClassTime: input.trialClassTime,
            trialClassDay: input.trialClassDay,
            tags: input.tags ? JSON.stringify(input.tags) : null,
            ...(isYhale
              ? { smsConsent: 0, smsConsentAt: null, smsConsentIp: null, smsConsentText: null }
              : {
                  smsConsent: 1,
                  smsConsentAt: new Date(),
                  smsConsentIp: ip ? String(ip).slice(0, 64) : null,
                  smsConsentText: input.smsConsentText,
                }),
          });

          const leadForIntegrations = {
            id: 0,
            parentName: input.parentName,
            kidName: input.kidName,
            kidAge: input.kidAge,
            programInterest: input.programInterest,
            motivation: input.motivation ?? null,
            email,
            phone: input.phone,
            additionalNotes: input.additionalNotes ?? null,
            pipelineStage: "new_lead" as const,
            recordType: "prospect" as const,
            trialPaidAmount: 0,
            internalNotes: null,
            utmSource: input.utmSource ?? null,
            utmMedium: input.utmMedium ?? null,
            utmCampaign: input.utmCampaign ?? null,
            utmContent: input.utmContent ?? null,
            trialClassDate: input.trialClassDate ?? null,
            trialClassTime: input.trialClassTime ?? null,
            trialClassDay: input.trialClassDay ?? null,
            nextFollowUpAt: null,
            followUpNote: null,
            tags: input.tags ? JSON.stringify(input.tags) : null,
            automationPaused: 0,
            automationPausedAt: null,
            automationPausedBy: null,
            automationPauseReason: null,
            smsConsent: isYhale ? 0 : 1,
            smsConsentAt: isYhale ? null : new Date(),
            smsConsentIp: isYhale ? null : ip ? String(ip).slice(0, 64) : null,
            smsConsentText: isYhale ? null : (input.smsConsentText ?? null),
            noOutboundCalls: 0,
            noOutboundCallsAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };

          // Fire Meta CAPI Lead event async (non-blocking)
          if (!isYhale) void fireLeadEvent({
            leadId: newLeadId,
            name: input.parentName,
            email,
            phone: input.phone,
            programInterest: input.programInterest,
            utmSource: input.utmSource,
            utmMedium: input.utmMedium,
            utmCampaign: input.utmCampaign,
            utmContent: input.utmContent,
          });
          // Fire n8n webhook async (non-blocking) -does not delay lead submission
          if (!isYhale) void fireN8nWebhook({
            leadId: newLeadId,
            name: input.parentName,
            email,
            phone: input.phone,
            programInterest: input.programInterest,
            utmSource: input.utmSource ?? null,
            utmMedium: input.utmMedium ?? null,
            utmCampaign: input.utmCampaign ?? null,
            utmContent: input.utmContent ?? null,
            trialClassDate: input.trialClassDate ?? null,
            trialClassTime: input.trialClassTime ?? null,
            trialClassDay: input.trialClassDay ?? null,
            timestamp: new Date().toISOString(),
          });
          // Pro shop / sale orders get their own email template (order summary,
          // fulfillment framing) instead of the "New Free Class Inquiry" email.
          // Slack + Google Sheets retired 2026-08-05: Slack duplicated the staff
          // email for a single Telegram-based team, and the Sheets export never
          // worked (unsigned JWT stub). Staff alert = email (Telegram covers
          // real-time on paid/signed paths).
          await Promise.all([
            isYhale
              // Master Jo's program: his inbox only, nothing to the TMA staff address.
              ? sendYhaleRegistration(merged ? merged.lead : leadForIntegrations)
              : isProShopOrder
              ? sendProShopOrderNotification(leadForIntegrations)
              : merged
                // Already in the system: say so, name the original source, list what changed.
                ? sendReturningLeadNotification(merged.lead, {
                    matchedBy: merged.matchedBy,
                    changes: merged.changes,
                    firstSeen: new Date(merged.lead.createdAt),
                    bookedTrial: !!input.trialClassDate,
                  })
                : sendEmailNotification(leadForIntegrations),
          ]);

          return {
            success: true,
            // The browser pixel fires its own Lead event with eventID = this value, which
            // is the same event_id the CAPI call above uses, so Meta counts it once.
            leadId: String(newLeadId),
            message: isProShopOrder
              ? "Thank you for your order! We will contact you within 24 hours to confirm and arrange payment."
              : isYhale
              ? "Thank you for registering! We will be in touch with the next steps."
              : "Thank you for your interest! We will contact you soon to schedule your free class.",
          };
        } catch (error) {
          console.error("Lead submission error:", error);
          throw new Error("Failed to submit lead. Please try again.");
        }
      }),

    // Admin: get all leads (tags returned as parsed array)
    getAll: publicProcedure.query(async () => {
      const allLeads = await getAllLeads();
      return allLeads.map(lead => ({
        ...lead,
        tags: lead.tags ? JSON.parse(lead.tags) as string[] : [],
      }));
    }),

    // Admin: update pipeline stage
    updateStage: publicProcedure
      .input(z.object({
        id: z.number(),
        stage: z.enum(["new_lead", "contacted", "trial_scheduled", "trial_paid", "trial_attended", "enrolled", "lost"]),
        trialPaidAmount: z.number().optional(),
      }))
      .mutation(async ({ input }) => {
        await updateLeadStage(input.id, input.stage, input.trialPaidAmount);
        // Fire Meta CAPI Purchase event when lead is marked as enrolled
        if (input.stage === 'enrolled') {
          const lead = await getLeadById(input.id);
          if (lead) {
            const TUITION: Record<string, number> = {
              taekwondo: 159, bjj: 159, kickboxing: 149,
              afterschool: 299, multiple: 199, summer_camp: 239,
            };
            const value = TUITION[lead.programInterest] ?? 159;
            void firePurchaseEvent({ leadId: lead.id, email: lead.email, phone: lead.phone, valueUsd: value });
          }
        }
        return { success: true };
      }),

    // Admin: update program interest
    updateProgram: publicProcedure
      .input(z.object({
        id: z.number(),
        programInterest: z.string().min(1),
      }))
      .mutation(async ({ input }) => {
        await updateLeadProgram(input.id, input.programInterest);
        return { success: true };
      }),

    // Admin: update internal notes
    updateNotes: publicProcedure
      .input(z.object({
        id: z.number(),
        internalNotes: z.string(),
      }))
      .mutation(async ({ input }) => {
        await updateLeadNotes(input.id, input.internalNotes);
        return { success: true };
      }),

    // Admin: update tags (replaces full array -client merges before calling)
    updateTags: publicProcedure
      .input(z.object({
        id: z.number(),
        tags: z.array(z.string()),
      }))
      .mutation(async ({ input }) => {
        await updateLeadTags(input.id, input.tags);
        return { success: true };
      }),

    // Internal: upsert a lead from Facebook Lead Ads (called by n8n sync workflow).
    // Matches by email -safe to call repeatedly; never overwrites notes, stage, or existing tags.
    upsertFromFacebook: publicProcedure
      .input(z.object({
        parentName: z.string(),
        kidName: z.string().optional().default(""),
        kidAge: z.string().optional().default(""),
        programInterest: z.string().optional().default("summer_camp"),
        // Optional on purpose: a lead with no email used to fail validation here and was
        // silently dropped by the n8n sync (it ignores errors). See upsertLeadFromFacebook.
        email: z.union([z.string().email(), z.literal("")]).optional().default(""),
        phone: z.string().optional().default(""),
        utmSource: z.string().optional(),
        utmMedium: z.string().optional(),
        utmCampaign: z.string().optional(),
        utmContent: z.string().optional(),
        tags: z.array(z.string()).optional(),
        smsConsent: z.boolean().optional(),
        smsConsentText: z.string().max(2000).optional(),
        fbLeadId: z.string().max(64).optional(),
        fbFormId: z.string().max(64).optional(),
      }))
      .mutation(async ({ input }) => {
        const result = await upsertLeadFromFacebook(input);

        // Only fire n8n intake sequence for brand-new leads (not updates)
        if (result.isNew) {
          // Staff email, same as a website lead. Until 2026-10-14 this path sent NONE: website
          // forms email staff from the server, but Facebook leads relied on the n8n intake
          // webhook, which has had zero executions. Only for NEW leads, so a retry or a
          // repeat submission cannot double-email.
          void (async () => {
            try {
              const created = await getLeadById(result.id);
              if (created) await sendEmailNotification(created);
            } catch (err) {
              console.error("[Facebook lead] staff email failed:", err);
            }
          })();
          void fireN8nWebhook({
            leadId: result.id,
            name: input.parentName,
            email: input.email,
            phone: input.phone || "",
            programInterest: input.programInterest || "summer_camp",
            utmSource: input.utmSource ?? "facebook",
            utmMedium: input.utmMedium ?? "lead_ad",
            utmCampaign: input.utmCampaign ?? null,
            utmContent: input.utmContent ?? null,
            trialClassDate: null,
            trialClassTime: null,
            trialClassDay: null,
            timestamp: new Date().toISOString(),
          });
        }

        return result;
      }),

    // Log an activity against a lead (called by n8n after email/sms sends)
    logActivity: publicProcedure
      .input(z.object({
        leadId: z.number(),
        type: z.enum(["email", "sms", "call", "note"]),
        subject: z.string().optional(),
        body: z.string().optional(),
        sentBy: z.string().optional(),  // n8n_intake | n8n_noshow | n8n_fbsync | staff
        status: z.string().optional(),  // sent | failed | opened
      }))
      .mutation(async ({ input }) => {
        const activity = await createLeadActivity({
          leadId: input.leadId,
          type: input.type,
          subject: input.subject ?? null,
          body: input.body ?? null,
          sentBy: input.sentBy ?? null,
          status: input.status ?? "sent",
        });
        return activity;
      }),

    // Get activity log for a lead (emails sent, SMS, calls, notes)
    getActivity: publicProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input }) => {
        return getLeadActivities(input.leadId);
      }),

    // ── Lead Conductor: structured automation pause (2026-05-19) ───────────
    // Workflows check leads.automationPaused boolean directly. Staff toggles via UI.
    pauseAutomation: publicProcedure
      .input(z.object({
        leadId: z.number(),
        reason: z.string().min(1).max(255),
        pausedBy: z.string().min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        await pauseLeadAutomation(input.leadId, input.pausedBy, input.reason);
        await createLeadActivity({
          leadId: input.leadId,
          type: "note",
          subject: "Automation paused",
          body: `Paused by ${input.pausedBy}. Reason: ${input.reason}`,
          sentBy: `staff:${input.pausedBy}`,
          status: "sent",
        });
        return { success: true };
      }),

    resumeAutomation: publicProcedure
      .input(z.object({
        leadId: z.number(),
        resumedBy: z.string().min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        await resumeLeadAutomation(input.leadId, input.resumedBy);
        await createLeadActivity({
          leadId: input.leadId,
          type: "note",
          subject: "Automation resumed",
          body: `Resumed by ${input.resumedBy}`,
          sentBy: `staff:${input.resumedBy}`,
          status: "sent",
        });
        return { success: true };
      }),

    // Admin: delete a lead
    delete: publicProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteLead(input.id);
        return { success: true };
      }),

    setFollowUp: publicProcedure
      .input(z.object({
        id: z.number(),
        nextFollowUpAt: z.string().nullable(),   // "YYYY-MM-DD", or null to clear
        note: z.string().nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        await setLeadFollowUp(input.id, input.nextFollowUpAt, input.note ?? null);
        return { success: true };
      }),

    // Admin: manually book a trial (walk-in / phone) from the calendar.
    bookManual: publicProcedure
      .input(z.object({
        leadId: z.number().int().positive().nullable().optional(),
        parentName: z.string().min(1).max(255),
        kidName: z.string().min(1).max(255),
        kidAge: z.string().max(50).nullable().optional(),
        phone: z.string().min(7).max(20),
        email: z.string().email().nullable().optional(),
        programInterest: z.string().min(1).max(255),
        trialClassDate: z.string().min(1).max(20),    // YYYY-MM-DD
        trialClassTime: z.string().max(20).nullable().optional(),
        trialClassDay: z.string().max(20).nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
      }))
      .mutation(async ({ input }) => manualBookTrial(input)),
  }),

  // ─── Lead Conductor: Sequence Queue (2026-05-19) ────────────────────────
  // Planned future touches per lead. The n8n Sequence Dispatcher polls
  // getDue() every 5 minutes and processes them. Staff can edit, skip,
  // cancel, or send-now any scheduled row from the Lead Conductor UI panel.
  sequence: router({
    listByLead: publicProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input }) => {
        return listSequenceByLead(input.leadId);
      }),

    scheduleTouch: publicProcedure
      .input(z.object({
        leadId: z.number(),
        channel: z.enum(["email", "sms", "call_reminder", "internal_task"]),
        sequenceKey: z.string().optional(),
        touchKey: z.string().min(1).max(100),
        scheduledFor: z.string(),  // ISO datetime
        touchSubject: z.string().optional(),
        touchBodyTemplate: z.string().optional(),
        createdBy: z.string().min(1).max(100).default("system"),
      }))
      .mutation(async ({ input }) => {
        const id = await scheduleSequenceTouch({
          leadId: input.leadId,
          channel: input.channel,
          sequenceKey: input.sequenceKey ?? null,
          touchKey: input.touchKey,
          scheduledFor: new Date(input.scheduledFor),
          touchSubject: input.touchSubject ?? null,
          touchBodyTemplate: input.touchBodyTemplate ?? null,
          createdBy: input.createdBy,
        });
        return { id };
      }),

    skipTouch: publicProcedure
      .input(z.object({
        id: z.number(),
        reason: z.string().min(1).max(255),
        updatedBy: z.string().min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        await skipSequenceTouch(input.id, input.reason, input.updatedBy);
        return { success: true };
      }),

    cancelTouch: publicProcedure
      .input(z.object({
        id: z.number(),
        reason: z.string().min(1).max(255),
        updatedBy: z.string().min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        await cancelSequenceTouch(input.id, input.reason, input.updatedBy);
        return { success: true };
      }),

    cancelBySequence: publicProcedure
      .input(z.object({
        leadId: z.number(),
        sequenceKey: z.string().min(1).max(100),
        reason: z.string().min(1).max(255),
        updatedBy: z.string().min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        await cancelSequenceByLeadAndKey(input.leadId, input.sequenceKey, input.reason, input.updatedBy);
        return { success: true };
      }),

    overrideTouch: publicProcedure
      .input(z.object({
        id: z.number(),
        touchSubject: z.string().optional(),
        touchBodyOverride: z.string().optional(),
        updatedBy: z.string().min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        await overrideSequenceTouch(
          input.id,
          { touchSubject: input.touchSubject, touchBodyOverride: input.touchBodyOverride },
          input.updatedBy,
        );
        return { success: true };
      }),

    triggerNow: publicProcedure
      .input(z.object({
        id: z.number(),
        updatedBy: z.string().min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        await triggerSequenceNow(input.id, input.updatedBy);
        return { success: true };
      }),

    // ── Dispatcher-facing endpoints (called by n8n) ──
    // List rows that are due. Caller MUST then call markProcessing to claim each.
    due: publicProcedure
      .input(z.object({ limit: z.number().min(1).max(200).optional() }).optional())
      .query(async ({ input }) => {
        return getDueSequenceTouches(input?.limit ?? 50);
      }),

    markProcessing: publicProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        // Deployment sentinel: if you see _version='v3-sentinel-2026-05-19' in the response,
        // the v3 code IS deployed. If you don't see it, deploys aren't taking effect.
        const beforeStatus = await getSequenceTouchById(input.id);
        const ok = await markTouchProcessing(input.id);
        const afterStatus = await getSequenceTouchById(input.id);
        return {
          claimed: ok,
          _version: 'v3-sentinel-2026-05-19',
          _debug: {
            beforeStatus: beforeStatus?.status ?? 'NOT_FOUND',
            afterStatus: afterStatus?.status ?? 'NOT_FOUND',
          },
        };
      }),

    markSent: publicProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await markTouchSent(input.id);
        return { success: true };
      }),

    markSkipped: publicProcedure
      .input(z.object({ id: z.number(), reason: z.string().max(255) }))
      .mutation(async ({ input }) => {
        await markTouchSkipped(input.id, input.reason);
        return { success: true };
      }),

    markFailed: publicProcedure
      .input(z.object({ id: z.number(), reason: z.string().max(1000) }))
      .mutation(async ({ input }) => {
        await markTouchFailed(input.id, input.reason);
        return { success: true };
      }),

    hasBeenSent: publicProcedure
      .input(z.object({ leadId: z.number(), touchKey: z.string().min(1).max(100) }))
      .query(async ({ input }) => {
        const sent = await hasTouchBeenSent(input.leadId, input.touchKey);
        return { sent };
      }),

    /**
     * Phase 4: fan-out enqueue. Lead Intake v3 calls this with a sequenceKey
     * (resolved by rules.route). Server-side schedules every active touch
     * in that sequence with proper delays. Idempotent.
     */
    enqueueSequence: publicProcedure
      .input(z.object({
        leadId: z.number().int().positive(),
        sequenceKey: z.string().min(1).max(100),
        startAt: z.string().datetime().optional(),
        createdBy: z.string().max(100).default("lead_intake_v3"),
        // When true, delayHours → delaySeconds (48h → 48s) for fast E2E tests.
        testMode: z.boolean().default(false),
      }))
      .mutation(async ({ input }) => {
        return enqueueSequenceForLead({
          leadId: input.leadId,
          sequenceKey: input.sequenceKey,
          startAt: input.startAt ? new Date(input.startAt) : undefined,
          createdBy: input.createdBy,
          testMode: input.testMode,
        });
      }),
  }),

  // ─── Students (ZenPlanner CSV import) ────────────────────────────────────
  students: router({
    // Admin: replace all students from CSV data
    import: publicProcedure
      .input(z.object({
        rows: z.array(z.object({
          name: z.string(),
          email: z.string().optional(),
          phone: z.string().optional(),
          programs: z.string().optional(),
          enrollmentDate: z.string().optional(),
          dob: z.string().optional(),
          beltRank: z.string().optional(),
          status: z.string().optional(),
          emergencyContact: z.string().optional(),
        })),
      }))
      .mutation(async ({ input }) => {
        const result = await upsertStudents(input.rows);
        return { success: true, count: input.rows.length, added: result.added, updated: result.updated };
      }),

    // Admin: get all students
    getAll: publicProcedure.query(async () => {
      // This path is PUBLIC (the check-in kiosk reads it), so never expose the
      // student profile photo here — child photos must not be enumerable by an
      // unauthenticated caller. The admin photo UI reads members.photo instead.
      return (await getAllStudents()).map(({ photoUrl, ...s }) => s);
    }),

    // Admin: search students
    search: publicProcedure
      .input(z.object({ query: z.string() }))
      .query(async ({ input }) => {
        if (!input.query.trim()) return getAllStudents();
        return searchStudents(input.query);
      }),
    // Get eligible students (15+ attendance since last promotion)
    getEligible: publicProcedure.query(async () => {
      const { getEligibleStudents } = await import('./db');
      return getEligibleStudents();
    }),
    // Promote a student's belt rank (records history).
    promoteBelt: publicProcedure
      .input(z.object({ studentId: z.number(), note: z.string().max(255).optional() }))
      .mutation(async ({ input, ctx }) => {
        const { promoteBeltRank } = await import('./db');
        return promoteBeltRank(input.studentId, { note: input.note, by: ctx.adminEmail ?? "staff" });
      }),
    // Demote a student's belt rank (records history; does not reset the promotion date).
    demoteBelt: publicProcedure
      .input(z.object({ studentId: z.number(), note: z.string().max(255).optional() }))
      .mutation(async ({ input, ctx }) => {
        const { demoteBeltRank } = await import('./db');
        return demoteBeltRank(input.studentId, { note: input.note, by: ctx.adminEmail ?? "staff" });
      }),
    // Jump directly to a specific rank (the dropdown). Validated against the sequence.
    setBelt: publicProcedure
      .input(z.object({ studentId: z.number().int().positive(), toRank: z.string().min(1), note: z.string().max(255).optional() }))
      .mutation(async ({ input, ctx }) => {
        const { setBeltRankTo } = await import('./db');
        const { isValidBeltRank } = await import('@shared/beltRanks');
        if (!isValidBeltRank(input.toRank)) throw new Error(`"${input.toRank}" is not a valid belt rank.`);
        return setBeltRankTo(input.studentId, input.toRank, { note: input.note, by: ctx.adminEmail ?? "staff" });
      }),
    // Testing readiness: current rank, next/prev, attendance vs threshold, auto vs
    // manual, and history. The auto flag is a hint; manualReadiness overrides it.
    beltStatus: publicProcedure.input(z.object({ studentId: z.number().int().positive() }))
      .query(async ({ input }) => { const { getBeltStatus } = await import('./db'); return getBeltStatus(input.studentId); }),
    beltHistory: publicProcedure.input(z.object({ studentId: z.number().int().positive() }))
      .query(async ({ input }) => { const { getBeltHistory } = await import('./db'); return getBeltHistory(input.studentId); }),
    // Manual ready/not-ready override (null = back to auto).
    setReadiness: publicProcedure.input(z.object({ studentId: z.number().int().positive(), value: z.enum(["ready", "not_ready", "auto"]) }))
      .mutation(async ({ input }) => { const { setTestingReadiness } = await import('./db'); await setTestingReadiness(input.studentId, input.value === "auto" ? null : input.value); return { ok: true }; }),
    // Update an existing student
    update: publicProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().optional(),
        email: z.string().nullable().optional(),
        phone: z.string().nullable().optional(),
        programs: z.string().nullable().optional(),
        enrollmentDate: z.string().nullable().optional(),
        dob: z.string().nullable().optional(),
        beltRank: z.string().nullable().optional(),
        status: z.string().nullable().optional(),
        emergencyContact: z.string().nullable().optional(),
        isEligibleOverride: z.number().int().min(0).max(1).optional(),
      }))
      .mutation(async ({ input }) => {
        const { updateStudent } = await import('./db');
        const { id, ...data } = input;
        return updateStudent(id, data);
      }),
    // Create a new student
    create: publicProcedure
      .input(z.object({
        name: z.string().min(1),
        email: z.string().nullable().optional(),
        phone: z.string().nullable().optional(),
        programs: z.string().nullable().optional(),
        enrollmentDate: z.string().nullable().optional(),
        dob: z.string().nullable().optional(),
        beltRank: z.string().nullable().optional(),
        status: z.string().nullable().optional(),
        emergencyContact: z.string().nullable().optional(),
        isEligibleOverride: z.number().int().min(0).max(1).optional(),
      }))
      .mutation(async ({ input }) => {
        const { createStudent } = await import('./db');
        return createStudent(input);
      }),
   }),
  // ─── Attendance ──────────────────────────────────────────────────────────
  attendance: router({
    // Check in a student (kiosk)
    checkIn: publicProcedure
      .input(z.object({
        studentId: z.number(),
        classDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }))
      .mutation(async ({ input }) => {
        const { checkInStudent } = await import('./db');
        return checkInStudent(input.studentId, input.classDate);
      }),
    // Get attendance count since last promotion
    countSincePromotion: publicProcedure
      .input(z.object({ studentId: z.number() }))
      .query(async ({ input }) => {
        const { getAttendanceSincePromotion } = await import('./db');
        return getAttendanceSincePromotion(input.studentId);
      }),
    // Manually set attendance count (staff override)
    setCount: publicProcedure
      .input(z.object({ studentId: z.number(), count: z.number().int().min(0).max(999) }))
      .mutation(async ({ input }) => {
        const { setAttendanceCount } = await import('./db');
        await setAttendanceCount(input.studentId, input.count);
        return { success: true };
      }),
  }),
  // ─── Facebook Ad Insights ─────────────────────────────────────────────────
  ads: router({
    // Get stored ad insights for the last N days
    getInsights: publicProcedure
      .input(z.object({ days: z.number().min(1).max(90).default(7) }))
      .query(async ({ input }) => {
        return getAdInsights(input.days);
      }),
    // Manually trigger a sync from Facebook Marketing API
    sync: publicProcedure
      .input(z.object({ days: z.number().min(1).max(30).default(7) }))
      .mutation(async ({ input }) => {
        return syncAdInsights(input.days);
      }),
  }),

  // =====================================================================
  // LIFECYCLE ARCHITECTURE v1 -tRPC ROUTERS (2026-05-20)
  // See: TMA_LIFECYCLE_ARCHITECTURE.md
  // All admin-UI editing of email content, intake rules, and stage history
  // goes through these procedures. n8n workflows also call routeLeadToSequence
  // and recordLifecycleTransition via these endpoints.
  // =====================================================================

  templates: router({
    list: publicProcedure.query(async () => listSequenceTemplates()),

    getById: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => getTemplateById(input.id)),

    get: publicProcedure
      .input(z.object({ sequenceKey: z.string().min(1), touchKey: z.string().min(1) }))
      .query(async ({ input }) => getTemplate(input.sequenceKey, input.touchKey)),

    create: publicProcedure
      .input(z.object({
        sequenceKey: z.string().min(1).max(100),
        touchKey: z.string().min(1).max(100),
        orderIndex: z.number().int().min(0).default(0),
        delayHours: z.number().int().min(0).default(0),
        channel: z.enum(["email", "sms", "call_reminder", "internal_task"]).default("email"),
        subject: z.string().max(500).optional(),
        bodyHtml: z.string().optional(),
        bodyText: z.string().optional(),
        displayName: z.string().max(255).optional(),
        description: z.string().optional(),
        createdBy: z.string().default("admin_ui"),
      }))
      .mutation(async ({ input }) => createTemplate(input)),

    update: publicProcedure
      .input(z.object({
        id: z.number().int().positive(),
        editedBy: z.string().min(1),
        changeNote: z.string().max(500).optional(),
        patch: z.object({
          subject: z.string().max(500).optional(),
          bodyHtml: z.string().optional(),
          bodyText: z.string().optional(),
          delayHours: z.number().int().min(0).optional(),
          isActive: z.number().int().min(0).max(1).optional(),
          displayName: z.string().max(255).optional(),
          description: z.string().optional(),
        }),
      }))
      .mutation(async ({ input }) => updateTemplate(input.id, input.patch, input.editedBy, input.changeNote)),

    history: publicProcedure
      .input(z.object({ templateId: z.number().int().positive() }))
      .query(async ({ input }) => getTemplateHistory(input.templateId)),

    /**
     * Phase 5: send a preview of the rendered template to a real inbox.
     * Used by the admin "Send test" button. Renders the template against a
     * sample lead (or a real leadId if provided), then POSTs to Resend.
     */
    sendTest: publicProcedure
      .input(z.object({
        templateId: z.number().int().positive(),
        recipient: z.string().email().optional(),
        sampleLeadId: z.number().int().positive().optional(),
      }))
      .mutation(async ({ input }) => sendTemplateTestEmail(input)),
  }),

  rules: router({
    list: publicProcedure
      .input(z.object({ activeOnly: z.boolean().default(false) }).optional())
      .query(async ({ input }) => listTriggerRules(input?.activeOnly ?? false)),

    create: publicProcedure
      .input(z.object({
        priority: z.number().int().default(100),
        ruleName: z.string().min(1).max(255),
        matchField: z.enum(["tag", "utmSource", "utmCampaign", "programInterest", "hasTrialDate"]),
        matchOperator: z.enum(["equals", "contains", "starts_with", "is_true"]).default("equals"),
        matchValue: z.string().max(255).optional(),
        sequenceKey: z.string().min(1).max(100),
        description: z.string().optional(),
        createdBy: z.string().default("admin_ui"),
      }))
      .mutation(async ({ input }) => createTriggerRule(input)),

    update: publicProcedure
      .input(z.object({
        id: z.number().int().positive(),
        patch: z.object({
          priority: z.number().int().optional(),
          ruleName: z.string().min(1).max(255).optional(),
          matchField: z.enum(["tag", "utmSource", "utmCampaign", "programInterest", "hasTrialDate"]).optional(),
          matchOperator: z.enum(["equals", "contains", "starts_with", "is_true"]).optional(),
          matchValue: z.string().max(255).optional(),
          sequenceKey: z.string().min(1).max(100).optional(),
          isActive: z.number().int().min(0).max(1).optional(),
          description: z.string().optional(),
          updatedBy: z.string().optional(),
        }),
      }))
      .mutation(async ({ input }) => updateTriggerRule(input.id, input.patch)),

    delete: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input }) => deleteTriggerRule(input.id)),

    /**
     * Routes a hypothetical lead through the active rule set.
     * Used by the admin UI "Test Rule" feature AND by Lead Intake v2's
     * intake router node (called via HTTP from n8n).
     */
    route: publicProcedure
      .input(z.object({
        tags: z.array(z.string()).optional(),
        utmSource: z.string().nullable().optional(),
        utmCampaign: z.string().nullable().optional(),
        programInterest: z.string().nullable().optional(),
        trialClassDate: z.string().nullable().optional(),
      }))
      .mutation(async ({ input }) => routeLeadToSequence(input)),
  }),

  lifecycle: router({
    /**
     * Records a stage transition. Used by:
     *  - Admin UI (staff manual stage change)
     *  - n8n Lead Intake v2 (initial stage assignment)
     *  - n8n Enrollment Auto-Reconciler (lead → enrolled)
     *  - n8n No-Show Recovery (trial_scheduled → no_show after 24h)
     *
     * Side effects (auto-applied in db.ts):
     *  - enrolled / lost / no_show_final → cancel all scheduled queue rows
     *
     * Rejects illegal transitions unless allowForce=true.
     */
    transition: publicProcedure
      .input(z.object({
        leadId: z.number().int().positive(),
        toStage: z.enum([
          "new_lead", "contacted", "trial_scheduled", "trial_paid",
          "trial_attended", "enrolled", "no_show", "no_show_final", "lost"
        ]),
        triggeredBy: z.string().min(1).max(100),
        reason: z.string().max(255).optional(),
        allowForce: z.boolean().default(false),
      }))
      .mutation(async ({ input }) => recordLifecycleTransition(input)),

    history: publicProcedure
      .input(z.object({ leadId: z.number().int().positive() }))
      .query(async ({ input }) => getLifecycleHistory(input.leadId)),

    checkLegal: publicProcedure
      .input(z.object({
        fromStage: z.string().nullable(),
        toStage: z.string().min(1),
      }))
      .query(async ({ input }) => ({ legal: isLegalTransition(input.fromStage, input.toStage) })),
  }),

  audit: router({
    log: publicProcedure
      .input(z.object({
        level: z.enum(["info", "warn", "error", "critical"]).default("info"),
        source: z.string().min(1).max(100),
        event: z.string().min(1).max(255),
        details: z.string().optional(),
        leadId: z.number().int().positive().optional(),
      }))
      .mutation(async ({ input }) => {
        await logAudit(input);
        return { ok: true };
      }),

    list: publicProcedure
      .input(z.object({
        level: z.enum(["info", "warn", "error", "critical"]).optional(),
        source: z.string().optional(),
        leadId: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(500).default(100),
      }).optional())
      .query(async ({ input }) => listAuditLog(input ?? {})),
  }),

  dispatcher: router({
    /**
     * Pre-send guard. Called by the Sequence Dispatcher BEFORE sending any touch.
     * Returns { ok: true, template } if safe, or { ok: false, reason } if it should be skipped.
     *
     * This is the single chokepoint that prevents:
     *   - sending to opted-out / enrolled / paused leads
     *   - sending content from inactive or missing templates
     *
     * Adding new global send-blocking rules? Add them here, not in n8n.
     */
    preSendCheck: publicProcedure
      .input(z.object({
        leadId: z.number().int().positive(),
        sequenceKey: z.string().min(1),
        touchKey: z.string().min(1),
      }))
      .mutation(async ({ input }) => preSendGuard(input)),

    /**
     * Phase 4: single endpoint the Sequence Dispatcher hits per due touch.
     * Runs preSendGuard, fetches the lead, renders the template, returns
     * everything needed to POST to Resend (subject, html, recipient).
     */
    fetchAndRender: publicProcedure
      .input(z.object({
        leadId: z.number().int().positive(),
        sequenceKey: z.string().min(1),
        touchKey: z.string().min(1),
      }))
      .mutation(async ({ input }) => fetchAndRenderForDispatch(input)),

    /**
     * Phase 4: close-the-loop after the dispatcher attempts a send.
     * Atomically updates queue row, writes activity log, writes audit.
     */
    confirmSent: publicProcedure
      .input(z.object({
        queueId: z.number().int().positive(),
        status: z.enum(["sent", "failed", "skipped"]),
        providerMessageId: z.string().max(255).optional(),
        providerStatus: z.number().int().optional(),
        failureReason: z.string().max(500).optional(),
        skipReason: z.string().max(255).optional(),
        // 2026-06-09: rendered HTML snapshot from the dispatcher (audit/compliance).
        renderedHtml: z.string().max(2000000).optional(),
      }))
      .mutation(async ({ input }) => confirmTouchDispatched(input)),
  }),

  // ─── Studio (2026-06-02) ────────────────────────────────────────────────
  // Phone-upload pipe for Arfa / Ms. Aniessa. Photos and short videos land
  // here, get tagged by vertical, and feed the martial-arts-ad-research skill.
  studio: router({
    list: publicProcedure
      .input(z.object({
        vertical: z.enum([
          "afterschool", "tkd", "kickboxing", "bjj",
          "summer_camp", "spring_break_camp", "camps_general", "all_programs",
        ]).optional(),
        kind: z.enum(["photo", "video"]).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      }))
      .query(async ({ input }) => listStudioAssets(input)),

    upload: publicProcedure
      .input(z.object({
        // 2026-06-04: multi-tag. First entry is the "primary" vertical (back-compat).
        // Single-tag uploads still work (just send a 1-element array).
        // `vertical` (singular) is still accepted for legacy clients and treated as
        // a 1-element tags array if `tags` is not provided.
        vertical: z.enum([
          "afterschool", "tkd", "kickboxing", "bjj",
          "summer_camp", "spring_break_camp", "camps_general", "all_programs",
        ]).optional(),
        tags: z.array(z.enum([
          "afterschool", "tkd", "kickboxing", "bjj",
          "summer_camp", "spring_break_camp", "camps_general", "all_programs",
        ])).min(1).max(8).optional(),
        filename: z.string().min(1).max(255),
        contentType: z.string().min(1).max(100),
        // base64-encoded file bytes -express.json limit is 150MB (covers ~100MB raw + base64 overhead)
        dataBase64: z.string().min(1),
        caption: z.string().max(2000).optional(),
        minorReleaseOnFile: z.boolean().optional(),
        // Loosened from z.string().email() to z.string() -iOS sessionStorage can hand us
        // a value that fails strict email validation (encoding edge cases), and we never
        // act on this field server-side beyond storing it.
        uploadedByEmail: z.string().max(320).optional(),
      }))
      .mutation(async ({ input }) => {
        const buf = Buffer.from(input.dataBase64, "base64");
        if (buf.length === 0) throw new Error("Empty upload");
        if (buf.length > 100 * 1024 * 1024) throw new Error("File too large (max 100MB)");
        // Resolve tags: prefer `tags` if provided, else wrap `vertical` as a 1-element array.
        const tagsArray = (input.tags && input.tags.length > 0)
          ? input.tags
          : (input.vertical ? [input.vertical] : null);
        if (!tagsArray) throw new Error("Must provide either `tags` (array) or `vertical` (single)");
        const primary = tagsArray[0];
        console.log(`[studio.upload] tags=${tagsArray.join(",")} name=${input.filename} ct=${input.contentType} size=${buf.length}`);
        const kind: "photo" | "video" = input.contentType.startsWith("video/") ? "video" : "photo";
        const safeName = input.filename.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
        const stamp = Date.now();
        const rand = Math.random().toString(36).slice(2, 8);
        const key = `studio/${primary}/${stamp}-${rand}-${safeName}`;
        await storagePut(key, buf, input.contentType);
        return await createStudioAsset({
          vertical: primary,
          tags: JSON.stringify(tagsArray),
          storageKey: key,
          originalName: input.filename,
          contentType: input.contentType,
          sizeBytes: buf.length,
          kind,
          caption: input.caption ?? null,
          minorReleaseOnFile: input.minorReleaseOnFile ?? false,
          uploadedByEmail: input.uploadedByEmail ?? null,
        });
      }),

    // 2026-06-04: retag a single asset (changes tags + primary vertical atomically).
    // Used by the gallery edit-tags modal AND by an admin bulk-fix flow.
    setTags: publicProcedure
      .input(z.object({
        id: z.number().int().positive(),
        tags: z.array(z.enum([
          "afterschool", "tkd", "kickboxing", "bjj",
          "summer_camp", "spring_break_camp", "camps_general", "all_programs",
        ])).min(1).max(8),
      }))
      .mutation(async ({ input }) => {
        await setStudioAssetTags(input.id, input.tags);
        return { success: true, primaryVertical: input.tags[0] } as const;
      }),

    getDownloadUrl: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => {
        const asset = await getStudioAssetById(input.id);
        if (!asset) throw new Error("Asset not found");
        const { url } = await storageGet(asset.storageKey);
        return { id: asset.id, storageKey: asset.storageKey, url };
      }),

    update: publicProcedure
      .input(z.object({
        id: z.number().int().positive(),
        caption: z.string().max(2000).nullable().optional(),
        minorReleaseOnFile: z.boolean().optional(),
        vertical: z.enum([
          "afterschool", "tkd", "kickboxing", "bjj",
          "summer_camp", "spring_break_camp", "camps_general", "all_programs",
        ]).optional(),
      }))
      .mutation(async ({ input }) => {
        const { id, ...patch } = input;
        await updateStudioAsset(id, patch);
        return { success: true } as const;
      }),

    delete: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        await deleteStudioAsset(input.id);
        return { success: true } as const;
      }),
  }),

  // ─── Calls (2026-06-06) ───────────────────────────────────────────────────
  // Powers the /admin "Today's Calls" tab. Until the 8am cron is set up in
  // n8n, generate() is also exposed so Arfa can manually pull the day's queue
  // from the UI.
  calls: router({
    listToday: publicProcedure
      .input(z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }))
      .query(async ({ input }) => listTodaysCalls(input.date)),

    // Live, date-aware call board (today + later this week), computed from leads.
    board: publicProcedure.query(async () => getCallBoard()),

    generateToday: publicProcedure
      .input(z.object({
        limit: z.number().int().min(1).max(20).default(5),
        activeVertical: z.string().max(100).optional(),
      }))
      .mutation(async ({ input }) => generateDailyCallQueue(input)),

    markOutcome: publicProcedure
      .input(z.object({
        id: z.number().int().positive(),
        status: z.enum([
          "pending", "answered", "voicemail", "no_answer",
          "booked", "not_interested", "callback_later", "skipped",
        ]),
        outcomeNotes: z.string().max(2000).optional(),
        calledBy: z.string().max(320),
      }))
      .mutation(async ({ input }) => {
        await markCallOutcome({
          id: input.id,
          status: input.status,
          outcomeNotes: input.outcomeNotes,
          calledBy: input.calledBy,
        });
        return { success: true } as const;
      }),

    // Get the last N activities for a single lead, so the call card can show
    // "last touched: opened day_3 yesterday at 4pm" without an extra round-trip.
    leadActivity: publicProcedure
      .input(z.object({
        leadId: z.number().int().positive(),
        limit: z.number().int().min(1).max(50).default(10),
      }))
      .query(async ({ input }) => getLeadActivities(input.leadId, input.limit)),
  }),

  // ─── Inbound (2026-06-06) ─────────────────────────────────────────────────
  // Receives parsed email replies from the Gmail polling worker. Worker auths
  // by sending the GMAIL_POLLER_SHARED_SECRET via the secret field; this is a
  // shared-secret check (no JWT) because the worker is server-to-server.
  inbound: router({
    emailReply: publicProcedure
      .input(z.object({
        secret: z.string().min(1),
        fromEmail: z.string().email(),
        subject: z.string().max(500),
        body: z.string().max(100000),
        gmailMessageId: z.string().min(1).max(255),
        receivedAtIso: z.string(),
      }))
      .mutation(async ({ input }) => {
        const expected = process.env.GMAIL_POLLER_SHARED_SECRET;
        if (!expected || input.secret !== expected) {
          throw new Error("Unauthorized");
        }
        const result = await recordInboundEmailReply({
          fromEmail: input.fromEmail,
          subject: input.subject,
          body: input.body,
          gmailMessageId: input.gmailMessageId,
          receivedAt: new Date(input.receivedAtIso),
        });
        return result;
      }),
  }),

  // ─── Automation Controls / Kill Switch (2026-06-11) ───────────────────────
  // Password-gated on the client (same gate as the admin dashboard / studio).
  controls: router({
    list: publicProcedure.query(async () => getAutomationControls()),

    set: publicProcedure
      .input(z.object({
        controlKey: z.string().min(1).max(64),
        enabled: z.boolean(),
        updatedBy: z.string().max(255),
      }))
      .mutation(async ({ input }) => {
        await setAutomationControl(input.controlKey, input.enabled, input.updatedBy);
        return { success: true } as const;
      }),

    setAll: publicProcedure
      .input(z.object({ enabled: z.boolean(), updatedBy: z.string().max(255) }))
      .mutation(async ({ input }) => {
        await setAllAutomations(input.enabled, input.updatedBy);
        return { success: true } as const;
      }),
  }),

  // ─── Trial Check-in (2026-06-11) ──────────────────────────────────────────
  // Powers /admin/checkin: the 8:30 PM "did they show?" view. Lists today's
  // (or a given date's) trial_scheduled leads with one-tap Showed/No-show.
  checkin: router({
    listForDate: publicProcedure
      .input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }))
      .query(async ({ input }) => {
        const date = input.date ?? new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const leads = await getLeadsByStagesAndTrialDate(
          ["trial_scheduled", "trial_attended", "no_show", "enrolled"], date
        );
        return { date, leads };
      }),

    mark: publicProcedure
      .input(z.object({
        leadId: z.number().int().positive(),
        showed: z.boolean(),
      }))
      .mutation(async ({ input }) => {
        await updateLeadStage(input.leadId, input.showed ? "trial_attended" : "no_show");
        return { success: true, stage: input.showed ? "trial_attended" : "no_show" } as const;
      }),
  }),

  // Personal admin to-do list (the "My Tasks" dashboard tab).
  tasks: router({
    list: publicProcedure.query(async () => listAdminTasks()),
    add: publicProcedure
      .input(z.object({
        title: z.string().min(1).max(500),
        notes: z.string().nullable().optional(),
        dueDate: z.string().nullable().optional(),
        createdBy: z.string().nullable().optional(),
      }))
      .mutation(async ({ input }) => ({ id: await addAdminTask(input) })),
    update: publicProcedure
      .input(z.object({
        id: z.number(),
        title: z.string().optional(),
        notes: z.string().nullable().optional(),
        done: z.boolean().optional(),
        dueDate: z.string().nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const { id, ...patch } = input;
        await updateAdminTask(id, patch);
        return { success: true };
      }),
    delete: publicProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteAdminTask(input.id);
        return { success: true };
      }),
  }),

  // ─── Waivers / in-person sign-up (2026-06-15) ─────────────────────────────
  // Public submit: a walk-in (QR / iPad / link) signs the guest waiver. It
  // matches or creates a lead so they land in the SAME pipeline as web leads,
  // and stores the signed waiver on file. list/byLead are the admin "on file" view.
  waiver: router({
    submit: publicProcedure
      .input(z.object({
        parentName: z.string().min(1).max(255),
        address: z.string().max(500).nullable().optional(),
        email: z.string().email(),
        phone: z.string().min(7).max(20),
        students: z.array(z.object({
          name: z.string().min(1).max(255),
          dob: z.string().max(20),   // YYYY-MM-DD
        })).min(1).max(3),
        interests: z.array(z.string()).max(12).default([]),
        signatureData: z.string().nullable().optional(),   // PNG data URL
        signedName: z.string().max(255).nullable().optional(),
        signedDate: z.string().min(1).max(20),   // YYYY-MM-DD
        disclaimerText: z.string().max(8000).nullable().optional(),
        source: z.enum(["walk_in", "online", "ipad", "trial", "event"]).default("walk_in"),
        smsConsent: z.boolean().optional(),
        smsConsentText: z.string().nullable().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;
        try {
          const result = await submitWaiver({ ...input, ip: ip ? String(ip) : null });
          const kids = input.students.map(s => s.name).filter(Boolean).join(", ");
          void sendTelegramMessage(
            (input.source === "event"
              ? `🎃 Trunk or Treat waiver\n${input.parentName} signed`
              : `📝 New in-person sign-up\n${input.parentName} signed the waiver`) +
            (kids ? ` for ${kids}` : "") +
            (result.matchedExisting ? `\n(matched an existing lead)` : "") +
            `\n${adminLink("/admin/waivers")}`
          ).catch(() => {});
          void sendWaiverNotification({
            parentName: input.parentName,
            studentName: kids || input.parentName,
            phone: input.phone,
            email: input.email,
            sourceLabel: input.source === "event" ? "Trunk or Treat event waiver" : "In-person sign-up",
          });
          return { success: true, leadId: result.leadId, matchedExisting: result.matchedExisting };
        } catch (error) {
          console.error("Waiver submission error:", error);
          throw new Error("Failed to submit waiver. Please try again.");
        }
      }),

    list: publicProcedure.query(async () => getAllWaivers()),
    byLead: publicProcedure
      .input(z.object({ leadId: z.number().int().positive() }))
      .query(async ({ input }) => getWaiversByLead(input.leadId)),
    delete: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input }) => { await deleteWaiver(input.id); return { success: true }; }),
  }),

  // ─── GCPS transportation authorization (2026-07-23) ──────────────────────
  // Our own DocuSign replacement for the GCPS Transportation Parent Authorization
  // (3026-RF). The parent fills + e-signs on /transportation; the server stamps
  // their answers + drawn signature onto the official TMA-customized PDF, stores
  // it, emails the signed PDF to the parent + staff, and records it under the
  // waivers system (source "transportation") so it shows in the dashboard.
  transportation: router({
    submit: publicProcedure
      .input(z.object({
        studentName: z.string().min(1).max(255),
        grade: z.string().max(40).optional(),
        teacher: z.string().max(120).optional(),
        homeAddress: z.string().max(300).optional(),
        aptBldg: z.string().max(40).optional(),
        homePhone: z.string().max(40).optional(),
        cellPhone: z.string().max(40).optional(),
        workPhone: z.string().max(40).optional(),
        schoolName: z.string().min(1).max(200),   // child's elementary school
        dateToBegin: z.string().max(40).optional(),
        parentEmail: z.string().email(),
        parentPhone: z.string().min(1).max(40),
        printedName: z.string().min(1).max(255),
        signedDate: z.string().min(1).max(20),
        signaturePngDataUrl: z.string().min(1),
        agreedToGuidelines: z.literal(true),
        guidelinesText: z.string().min(1).max(8000),
        smsConsentText: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;

        // 1) Stamp the parent's answers + signature onto the GCPS PDF.
        const pdfBytes = await fillTransportationPdf({
          studentName: input.studentName,
          grade: input.grade,
          teacher: input.teacher,
          homeAddress: input.homeAddress,
          aptBldg: input.aptBldg,
          homePhone: input.homePhone,
          cellPhone: input.cellPhone,
          workPhone: input.workPhone,
          schoolName: input.schoolName,
          dateToBegin: input.dateToBegin,
          printedName: input.printedName,
          signedDate: input.signedDate,
          signaturePngDataUrl: input.signaturePngDataUrl,
        });
        const pdfBuffer = Buffer.from(pdfBytes);
        const pdfBase64 = pdfBuffer.toString("base64");

        // 2) Store the signed PDF.
        let pdfUrl: string | null = null;
        try {
          const safe = input.studentName.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
          const key = `transportation/${new Date().toISOString().slice(0, 10)}-${safe}-${Math.floor(Math.random() * 1e6)}.pdf`;
          const put = await storagePut(key, pdfBuffer, "application/pdf");
          pdfUrl = put.url;
        } catch (err) {
          console.error("[transportation] PDF storage failed (continuing):", err);
        }

        // 3) Record it under the waivers system (matches/creates the lead by email).
        const summary =
          `GCPS Transportation Parent Authorization\n` +
          `Student: ${input.studentName}${input.grade ? ` (grade ${input.grade})` : ""}` +
          `${input.teacher ? `, teacher ${input.teacher}` : ""}\n` +
          `School: ${input.schoolName}\n` +
          `Home address: ${input.homeAddress ?? "-"}${input.aptBldg ? ` Apt ${input.aptBldg}` : ""}\n` +
          `Home phone: ${input.homePhone ?? "-"} | Cell: ${input.cellPhone ?? "-"} | Work: ${input.workPhone ?? "-"}\n` +
          `Date to begin: ${input.dateToBegin ?? "-"}\n` +
          `Agreed to GCPS transportation guidelines.\n\n${input.guidelinesText}`;

        const result = await submitWaiver({
          parentName: input.printedName,
          address: input.homeAddress ?? null,
          email: input.parentEmail,
          phone: input.parentPhone,
          students: [{ name: input.studentName, dob: "" }],
          interests: [],
          signatureData: input.signaturePngDataUrl,
          signedName: input.printedName,
          signedDate: input.signedDate,
          disclaimerText: summary,
          source: "transportation",
          pdfUrl,
          ip: ip ? String(ip) : null,
          ...(input.smsConsentText ? { smsConsent: true, smsConsentText: input.smsConsentText } : {}),
        });

        // 4) Email the signed PDF to parent + staff (non-blocking).
        void sendTransportationForm({
          parentEmail: input.parentEmail,
          parentName: input.printedName,
          studentName: input.studentName,
          pdfBase64,
        });
        void sendTelegramMessage(
          `🚌 <b>Transportation form signed</b>\n${input.printedName} · ${input.studentName}\nSchool: ${input.schoolName}\n${adminLink("/admin/waivers")}`
        ).catch(() => {});

        return { success: true, pdfUrl, waiverId: result.waiverId };
      }),
  }),

  // ─── Field-trip one-off payments (2026-06-22) ────────────────────────────
  // Standalone Stripe checkout for camp field-trip fees ($25 per kid per week),
  // billed outside the camp registration (e.g. a family who enrolled for camp
  // but is paying the field-trip fee separately). The amount is computed
  // server-side from a slot count (campers x weeks) so a tampered URL cannot set
  // an arbitrary price. No DB row: the PaymentIntent metadata is the record
  // (searchable in Stripe), and confirm pings staff on success.
  fieldTrip: router({
    createIntent: publicProcedure
      .input(z.object({
        payerName: z.string().min(1).max(255),
        email: z.string().email().nullable().optional(),
        detail: z.string().max(300).optional(),
        slots: z.number().int().min(1).max(50),   // field-trip slots = campers x weeks, $25 each
      }))
      .mutation(async ({ input }) => {
        const FIELD_TRIP = 25_00;
        const amount = FIELD_TRIP * input.slots;
        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.create({
          amount,
          currency: "usd",
          // Card only (card also surfaces Apple Pay + Google Pay in the Payment
          // Element). This removes Klarna / Affirm / Amazon Pay / Cash App that
          // Stripe's automatic payment methods would otherwise pull in.
          payment_method_types: ["card"],
          // Stripe emails the payer a receipt on success (live mode) when set.
          ...(input.email ? { receipt_email: input.email } : {}),
          metadata: {
            product: "camp_field_trip",
            payerName: input.payerName,
            email: input.email ?? "",
            detail: (input.detail ?? "").slice(0, 300),
            slots: String(input.slots),
          },
        });
        return { clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id, amount };
      }),

    confirm: publicProcedure
      .input(z.object({ paymentIntentId: z.string() }))
      .mutation(async ({ input }) => {
        const stripe = getStripe();
        const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId);
        if (pi.status === "succeeded") {
          const m = pi.metadata || {};
          // Durable record so this one-off shows up in the dashboard, not only
          // in Stripe + Telegram. Idempotent on the PaymentIntent id.
          await insertOneOffPayment({
            product: "camp_field_trip",
            payerName: m.payerName || "Camp family",
            detail: m.detail || null,
            email: m.email || null,
            amountCents: pi.amount,
            stripePaymentIntentId: pi.id,
            stripePaymentStatus: pi.status,
          }).catch((e) => console.error("[fieldTrip] one-off record failed:", e));
          void sendTelegramMessage(
            `🎟️ <b>Field trip paid</b>\n` +
            `${m.payerName || "Camp family"} · $${(pi.amount / 100).toFixed(2)}\n` +
            `${m.detail || ""}`
          );
          if (m.email) {
            void sendFieldTripConfirmation({
              payerName: m.payerName || "",
              parentEmail: m.email,
              slots: Number(m.slots) || 0,
              amountCents: pi.amount,
              detail: m.detail || undefined,
            });
          }
        }
        return { status: pi.status };
      }),
  }),

  // ─── After-School supply fee ($65) one-off (2026-08-03) ───────────────────
  // Private payment link for the annual after-school supply fee, for families
  // who completed registration without it (includeSupplyFee=false). Fixed $65
  // server-side so a tampered URL cannot change the price. Metadata is the
  // record; confirm pings staff. Card only (+ Apple/Google Pay wallets).
  supplyFee: router({
    createIntent: publicProcedure
      .input(z.object({
        payerName: z.string().min(1).max(255),
        email: z.string().email().nullable().optional(),
        studentName: z.string().max(255).optional(),
      }))
      .mutation(async ({ input }) => {
        const amount = 65_00;
        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.create({
          amount,
          currency: "usd",
          payment_method_types: ["card"],
          ...(input.email ? { receipt_email: input.email } : {}),
          metadata: {
            product: "afterschool_supply_fee",
            payerName: input.payerName,
            studentName: input.studentName ?? "",
            email: input.email ?? "",
          },
        });
        return { clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id, amount };
      }),
    confirm: publicProcedure
      .input(z.object({ paymentIntentId: z.string() }))
      .mutation(async ({ input }) => {
        const stripe = getStripe();
        const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId);
        if (pi.status === "succeeded") {
          const m = pi.metadata || {};
          // Durable record so this one-off shows up in the dashboard, not only
          // in Stripe + Telegram. Idempotent on the PaymentIntent id.
          await insertOneOffPayment({
            product: "afterschool_supply_fee",
            payerName: m.payerName || "Parent",
            studentName: m.studentName || null,
            email: m.email || null,
            amountCents: pi.amount,
            stripePaymentIntentId: pi.id,
            stripePaymentStatus: pi.status,
          }).catch((e) => console.error("[supplyFee] one-off record failed:", e));
          void sendTelegramMessage(
            `🎒 <b>After-school supply fee paid</b>\n` +
            `${m.payerName || "Parent"}${m.studentName ? ` · ${m.studentName}` : ""} · $${(pi.amount / 100).toFixed(2)}`
          ).catch(() => {});
          // Customer receipt (best-effort; skipped silently if no email — staff can
          // re-send later from the transaction row).
          if (m.email) void sendPaymentReceipt({ email: m.email, amountCents: pi.amount, description: "After-school supply fee", payerName: m.payerName || null, referenceId: pi.id }).catch(() => {});
        }
        return { status: pi.status };
      }),
  }),


  // ─── Bake sale QR checkout (/bake-sale, 2026-09-14) ──────────────────────
  // One QR beside the table opens /bake-sale. Customer picks items, optionally
  // adds a fundraiser contribution, and pays on Stripe's HOSTED Checkout page
  // (no card fields ever touch this site). Prices come ONLY from
  // shared/bakeSaleProducts.ts: the browser sends ids and quantities, the
  // server looks up every id and builds the line items itself, so a tampered
  // payload cannot change a price. The DB row is written by the WEBHOOK
  // (checkout.session.completed), never by the client redirect.
  bakeSale: router({
    // Public menu. Lets the page render without bundling the whole config and
    // keeps "what is for sale" a server decision.
    menu: publicProcedure.query(() => ({
      eventName: bakeSaleConfig.eventName,
      bannerImage: bakeSaleConfig.bannerImage,
      cause: bakeSaleConfig.cause,
      goal: bakeSaleConfig.goal,
      contributionOptions: bakeSaleConfig.contributionOptions,
      minContribution: MIN_CONTRIBUTION_CENTS,
      maxContribution: MAX_CONTRIBUTION_CENTS,
      products: activeBakeSaleProducts().map(p => ({
        id: p.id,
        name: p.name,
        description: p.description,
        unitAmount: p.unitAmount,
        allergenWarning: p.allergenWarning ?? null,
        image: p.image ?? null,
        maxQuantity: maxQuantityFor(p),
      })),
    })),

    createCheckout: publicProcedure
      .input(z.object({
        items: z.array(z.object({
          // NOTE: no price field on purpose. A price sent by the browser would
          // be ignored anyway; not accepting one makes that explicit.
          productId: z.string().min(1).max(64),
          quantity: z.number().int().min(1).max(DEFAULT_MAX_QUANTITY),
        })).min(1).max(MAX_LINE_ITEMS),
        contributionCents: z.number().int().min(0).max(MAX_CONTRIBUTION_CENTS).optional(),
        origin: z.string().url().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // 1. Resolve every id against the trusted config. Unknown or inactive
        //    ids are a hard error, not a silently skipped line.
        const seen = new Set<string>();
        const lines: { name: string; description?: string; unitAmount: number; quantity: number }[] = [];
        let subtotal = 0;
        for (const item of input.items) {
          if (seen.has(item.productId)) throw new Error("Duplicate item in cart.");
          seen.add(item.productId);
          const product = findActiveProduct(item.productId);
          if (!product) throw new Error("That item is no longer available. Please refresh the page.");
          if (item.quantity > maxQuantityFor(product)) {
            throw new Error(`Maximum ${maxQuantityFor(product)} of ${product.name} per order. Please see us at the table for a larger order.`);
          }
          subtotal += product.unitAmount * item.quantity;
          lines.push({
            name: product.name,
            description: product.description.slice(0, 250),
            unitAmount: product.unitAmount,   // from config, never from the client
            quantity: item.quantity,
          });
        }

        // 2. Contribution: optional, bounded, and its own line item.
        const contribution = input.contributionCents ?? 0;
        if (contribution > 0 && contribution < MIN_CONTRIBUTION_CENTS) {
          throw new Error(`The smallest contribution is ${formatCents(MIN_CONTRIBUTION_CENTS)}.`);
        }
        if (contribution > 0) {
          lines.push({ name: CONTRIBUTION_LINE_NAME, unitAmount: contribution, quantity: 1 });
        }

        const total = subtotal + contribution;
        if (total <= 0) throw new Error("Your cart is empty.");
        if (total > MAX_ORDER_CENTS) {
          throw new Error("That order is larger than this page handles. Please see us at the table.");
        }

        // 3. Short, human-readable order number. Staff read this off the phone
        //    screen, so it is 6 chars of unambiguous alphabet (no O/0/I/1).
        const orderId = randomOrderId();

        // Only ever use our own origin for the return URLs. An attacker-supplied
        // origin would turn the success redirect into an open redirect.
        const origin = allowedOrigin(ctx?.req?.headers?.origin as string | undefined, input.origin);

        const stripe = getStripe();
        const session = await stripe.checkout.sessions.create({
          mode: "payment",
          // Card covers Apple Pay and Google Pay in hosted Checkout. Listing it
          // explicitly keeps Klarna / Affirm / Cash App out, matching every other
          // TMA payment page.
          payment_method_types: ["card"],
          line_items: lines.map(l => ({
            quantity: l.quantity,
            price_data: {
              currency: bakeSaleConfig.currency,
              unit_amount: l.unitAmount,
              product_data: { name: l.name, ...(l.description ? { description: l.description } : {}) },
            },
          })),
          // No shipping, no account, no saved card. This is a table transaction.
          billing_address_collection: "auto",
          success_url: `${origin}/bake-sale/success?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/bake-sale?checkout=cancelled`,
          metadata: {
            source: "bake_sale_qr",
            orderId,
            eventName: bakeSaleConfig.eventName,
            contributionCents: String(contribution),
            itemSummary: lines.map(l => `${l.quantity}x ${l.name}`).join(", ").slice(0, 450),
          },
        });

        return { url: session.url, sessionId: session.id, orderId, total };
      }),

    // Success page verification. The URL alone proves nothing, so this asks
    // Stripe directly and returns only what the screen needs to display.
    verifySession: publicProcedure
      .input(z.object({ sessionId: z.string().min(1).max(255) }))
      .query(async ({ input }) => {
        const stripe = getStripe();
        let session;
        try {
          session = await stripe.checkout.sessions.retrieve(input.sessionId, { expand: ["line_items"] });
        } catch {
          // Unknown / malformed id. Never leak the Stripe error text.
          return { paid: false as const };
        }
        if (session.payment_status !== "paid") return { paid: false as const };
        return {
          paid: true as const,
          orderId: session.metadata?.orderId ?? session.id.slice(-6).toUpperCase(),
          amountTotal: session.amount_total ?? 0,
          eventName: session.metadata?.eventName ?? bakeSaleConfig.eventName,
          paidAt: new Date((session.created ?? Math.floor(Date.now() / 1000)) * 1000).toISOString(),
          items: (session.line_items?.data ?? []).map(li => ({
            name: li.description ?? "Item",
            quantity: li.quantity ?? 1,
            amount: li.amount_total ?? 0,
          })),
        };
      }),
  }),

  // One-off payment records (supply fee, field trip) so they are reconcilable
  // in the dashboard instead of living only in Stripe + Telegram scrollback.
  payments: router({
    listOneOff: publicProcedure.query(async () => getOneOffPayments()),
    // Email (or re-email) a receipt for a one-off payment (supply fee, field trip).
    // Handles "no email on file / send it later": staff type/confirm the address.
    resendOneOffReceipt: publicProcedure.input(z.object({ paymentId: z.number().int().positive(), email: z.string().email() }))
      .mutation(async ({ input }) => {
        const p = (await getOneOffPayments()).find(x => x.id === input.paymentId);
        if (!p) throw new Error("Payment not found.");
        const label = p.product === "afterschool_supply_fee" ? "After-school supply fee" : p.product === "field_trip" ? "Field trip" : p.product.replace(/_/g, " ");
        await sendPaymentReceipt({ email: input.email, amountCents: p.amountCents, description: p.detail ? `${label} — ${p.detail}` : label, paidOn: String(p.paidAt).slice(0, 10), payerName: p.payerName, referenceId: p.stripePaymentIntentId });
        return { sent: true, email: input.email };
      }),
  }),

  // Write-action confirm-flow: an action is proposed (does nothing), then a human
  // confirms it (executes once, idempotent) or rejects it. See server/action-flow.ts.
  actions: router({
    listPending: publicProcedure.query(async () =>
      (await listPendingActions("proposed")).map(a => ({ id: a.id, actionType: a.actionType, title: a.title, preview: a.preview, proposedBy: a.proposedBy, createdAt: a.createdAt }))),
    listRecent: publicProcedure.query(async () =>
      (await listPendingActions(undefined, 30)).map(a => ({ id: a.id, actionType: a.actionType, title: a.title, status: a.status, proposedBy: a.proposedBy, confirmedBy: a.confirmedBy, createdAt: a.createdAt, executedAt: a.executedAt }))),
    // Single action detail — used by the assistant's inline Approve card to show
    // the exact effect and reflect status after confirm/reject.
    get: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => {
        const a = await getPendingAction(input.id);
        if (!a) return null;
        let payload: Record<string, unknown> | null = null;
        try { payload = a.payload ? JSON.parse(a.payload) : null; } catch { payload = null; }
        let result: Record<string, unknown> | null = null;
        try { result = a.result ? JSON.parse(a.result) : null; } catch { result = null; }
        const undoable = a.status === "executed" && !!result && "_undo" in result;
        return { id: a.id, actionType: a.actionType, title: a.title, preview: a.preview, status: a.status, confirmedBy: a.confirmedBy, payload, undoable };
      }),
    confirm: publicProcedure.input(z.object({ id: z.number().int().positive(), overridePayload: z.record(z.string(), z.unknown()).optional() }))
      .mutation(async ({ input, ctx }) => confirmAction(input.id, ctx.adminEmail ?? "admin", input.overridePayload)),
    reject: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => { await rejectAction(input.id, ctx.adminEmail ?? "admin"); return { ok: true }; }),
    undo: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => undoAction(input.id, ctx.adminEmail ?? "admin")),
    // Manual proposer (also what the assistant will call to draft an email for review).
    proposeEmail: publicProcedure.input(z.object({ to: z.string().email(), subject: z.string().min(1).max(255), html: z.string().min(1).max(20000) }))
      .mutation(async ({ input, ctx }) => proposeAction("send_email", input, ctx.adminEmail ?? "admin")),
  }),

  // Membership engine (read). Write operations (enroll/change/pause/cancel/adjust)
  // land next as confirm-flow handlers. See docs/OPERATIONS_SOPS.md.
  memberships: router({
    list: publicProcedure.query(async () => listMemberships()),
    get: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => {
        const membership = await getMembership(input.id);
        if (!membership) return null;
        const charges = await listMembershipCharges(input.id);
        return { membership, charges };
      }),
    // Direct staff mutations (the dashboard shows an inline confirm before calling).
    create: publicProcedure.input(z.object({
      studentName: z.string().min(1).max(255),
      parentName: z.string().max(255).optional(),
      email: z.string().email().optional(),
      phone: z.string().max(40).optional(),
      program: z.string().min(1).max(40),
      planLabel: z.string().max(80).optional(),
      monthlyAmountCents: z.number().int().min(0),
      discountCents: z.number().int().min(0).optional(),
      discountNote: z.string().max(255).optional(),
      startDate: z.string().max(20).optional(),
      termMonths: z.number().int().min(1).max(60).optional(),
      billingDay: z.number().int().min(1).max(28).optional(),
      contractNote: z.string().max(500).optional(),
    })).mutation(async ({ input }) => createMembership(input)),
    change: publicProcedure.input(z.object({ id: z.number().int().positive(), program: z.string().max(40).optional(), planLabel: z.string().max(80).optional(), monthlyAmountCents: z.number().int().min(0).optional(), prorate: z.boolean().optional() }))
      .mutation(async ({ input }) => { const { id, ...changes } = input; await changeMembership(id, changes); return { ok: true }; }),
    setDiscount: publicProcedure.input(z.object({ id: z.number().int().positive(), discountCents: z.number().int().min(0), note: z.string().max(255).optional() }))
      .mutation(async ({ input }) => { await setMembershipDiscount(input.id, input.discountCents, input.note ?? null); return { ok: true }; }),
    pause: publicProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ input }) => { await pauseMembership(input.id); return { ok: true }; }),
    resume: publicProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ input }) => { await resumeMembership(input.id); return { ok: true }; }),
    cancel: publicProcedure.input(z.object({ id: z.number().int().positive(), immediate: z.boolean() })).mutation(async ({ input }) => { await cancelMembership(input.id, { immediate: input.immediate }); return { ok: true }; }),
    adjustCharge: publicProcedure.input(z.object({ chargeId: z.number().int().positive(), amountCents: z.number().int().min(0).optional(), status: z.enum(["scheduled", "waived", "canceled", "paid"]).optional(), note: z.string().max(255).optional() }))
      .mutation(async ({ input, ctx }) => { const { chargeId, ...changes } = input; await adjustCharge(chargeId, changes, ctx.adminEmail ?? "admin"); return { ok: true }; }),
    // Autopay: create a Stripe Checkout (setup) link to collect the card; the
    // webhook attaches it to the membership on completion.
    setupCardSession: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        // Card collection is its own gate now, separate from charging. Refuse to
        // mint a setup link unless collection is enabled (CARD_COLLECTION_ENABLED).
        if (!ENV.cardCollectionEnabled) throw new Error("Card collection is currently off. Turn on CARD_COLLECTION_ENABLED to collect cards.");
        const proto = String((ctx.req.headers["x-forwarded-proto"] as string) || "https").split(",")[0];
        const host = ctx.req.headers.host || "tmatkd.com";
        return createCardSetupSession(input.id, `${proto}://${host}`);
      }),
    // Manual trigger for the due-charge job (also runs on a schedule). No-op unless
    // MEMBERSHIP_AUTOCHARGE_ENFORCE is on.
    chargeDueNow: publicProcedure.mutation(async () => chargeDueMemberships()),
    // Family payer + its cards on file (primary = the default the family is charged).
    billing: publicProcedure.input(z.object({ id: z.number().int().positive() })).query(async ({ input }) => {
      // Two independent gates now:
      //  - cardCollectionEnabled: staff can save cards (CARD_COLLECTION_ENABLED).
      //  - autochargeEnabled: the daily job actually charges (MEMBERSHIP_AUTOCHARGE_ENFORCE).
      // The card UI enables on collection; paymentsEnabled is kept as an alias of
      // cardCollectionEnabled for the existing client card gate.
      const cardCollectionEnabled = ENV.cardCollectionEnabled && !!ENV.tmaStripeSecretKey;
      const autochargeEnabled = ENV.membershipAutochargeEnforce && !!ENV.tmaStripeSecretKey;
      const flags = { paymentsEnabled: cardCollectionEnabled, cardCollectionEnabled, autochargeEnabled };
      const m = await getMembership(input.id);
      const empty = { payer: null, cards: [] as { id: string; brand: string; last4: string; exp: string; primary: boolean }[], siblings: [] as { id: number; student: string; program: string }[], ...flags };
      if (!m?.payerId) return empty;
      const [payer, cards, members] = await Promise.all([getPayer(m.payerId), listPayerCards(m.payerId), listMembershipsByPayer(m.payerId)]);
      return { payer, cards, siblings: members.filter(x => x.id !== m.id).map(x => ({ id: x.id, student: x.studentName, program: x.program })), ...flags };
    }),
    setPrimaryCard: publicProcedure.input(z.object({ id: z.number().int().positive(), paymentMethodId: z.string() }))
      .mutation(async ({ input }) => {
        const m = await getMembership(input.id);
        if (!m?.payerId) throw new Error("No card on file for this membership yet.");
        await setPayerPrimaryCard(m.payerId, input.paymentMethodId);
        return { ok: true };
      }),
    removeCard: publicProcedure.input(z.object({ id: z.number().int().positive(), paymentMethodId: z.string() }))
      .mutation(async ({ input }) => {
        const m = await getMembership(input.id);
        if (!m?.payerId) throw new Error("No card on file for this membership.");
        await detachPayerCard(m.payerId, input.paymentMethodId);
        return { ok: true };
      }),
    // Family payer picker: list payers, and assign this membership to one (or a
    // new one) so siblings share a card.
    listPayers: publicProcedure.query(async () => (await listPayers()).map(p => ({ id: p.id, name: p.name, email: p.email, hasCard: !!p.stripeCustomerId }))),
    assignPayer: publicProcedure.input(z.object({ id: z.number().int().positive(), payerId: z.number().int().positive().nullable().optional(), newPayer: z.object({ name: z.string().min(1).max(255), email: z.string().email().optional(), phone: z.string().max(40).optional() }).optional() }))
      .mutation(async ({ input }) => {
        let payerId: number | null = input.payerId ?? null;
        if (input.newPayer) payerId = await insertPayer(input.newPayer);
        await updateMembership(input.id, { payerId });
        return { ok: true, payerId };
      }),

    // Bulk-link imported siblings to ONE family payer. Groups unlinked active
    // memberships by shared email/phone (union-find, so a family sharing either is
    // one group), reuses an existing payer when one matches by contact, else creates
    // one. dryRun previews; idempotent (already-linked and canceled are skipped).
    bulkAssignPayers: publicProcedure.input(z.object({ dryRun: z.boolean().optional() }))
      .mutation(async ({ input }) => {
        const nEmail = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
        const nPhone = (s: string | null | undefined) => (s ?? "").replace(/[^0-9]/g, "");
        const memberships = await listMemberships();
        const payers = await listPayers();
        const cand = memberships.filter(m => m.status !== "canceled" && !m.payerId);
        // union-find over candidates by shared email or phone
        const parent = new Map<number, number>();
        cand.forEach(m => parent.set(m.id, m.id));
        const find = (x: number): number => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; while (parent.get(x) !== r) { const n = parent.get(x)!; parent.set(x, r); x = n; } return r; };
        const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
        const byEmail = new Map<string, number>(), byPhone = new Map<string, number>();
        for (const m of cand) {
          const e = nEmail(m.email), p = nPhone(m.phone);
          if (e) { if (byEmail.has(e)) union(m.id, byEmail.get(e)!); else byEmail.set(e, m.id); }
          if (p) { if (byPhone.has(p)) union(m.id, byPhone.get(p)!); else byPhone.set(p, m.id); }
        }
        const groups = new Map<number, typeof cand>();
        for (const m of cand) { const r = find(m.id); if (!groups.has(r)) groups.set(r, []); groups.get(r)!.push(m); }
        let linked = 0, payersCreated = 0; const noContact: string[] = []; const plan: { members: string[]; action: string }[] = [];
        for (const grp of Array.from(groups.values())) {
          const e = grp.map(m => nEmail(m.email)).find(Boolean) || "";
          const p = grp.map(m => nPhone(m.phone)).find(Boolean) || "";
          if (!e && !p) { grp.forEach(m => noContact.push(m.studentName)); continue; }
          let payerId = payers.find(pr => (e && nEmail(pr.email) === e) || (p && nPhone(pr.phone) === p))?.id ?? null;
          plan.push({ members: grp.map(m => m.studentName), action: payerId ? "link to existing payer" : "create new family payer" });
          if (input.dryRun) { if (!payerId) payersCreated++; linked += grp.length; continue; }
          if (!payerId) { payerId = await insertPayer({ name: grp.find(m => m.parentName)?.parentName || `Family (${e || p})`, email: grp.find(m => m.email)?.email ?? null, phone: grp.find(m => m.phone)?.phone ?? null }); payersCreated++; }
          for (const m of grp) { await updateMembership(m.id, { payerId }); linked++; }
        }
        return { dryRun: !!input.dryRun, examined: cand.length, families: plan.length, linked, payersCreated, noContact, plan };
      }),
  }),

  // Members — unified People→Members view: memberships + afterschool registrations
  // projected into one person-row each (see server/members.ts). Read-side only,
  // except setupAfterschoolBilling which promotes an afterschool reg to a real
  // membership so recurring billing can be configured.
  members: router({
    overview: publicProcedure.query(async () => memberOverview()),
    list: publicProcedure.query(async () => memberList()),
    setupAfterschoolBilling: publicProcedure.input(z.object({ afterschoolRegId: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        const reg = (await getAfterschoolRegistrations()).find(r => r.id === input.afterschoolRegId);
        if (!reg) throw new Error("Afterschool registration not found.");
        // Idempotency (rule D8): a double-click / repeat call must not create a
        // second afterschool membership (with a second 12-month charge schedule).
        // 1) Exact link on the source registration (memberships.afterschoolRegId is
        //    UNIQUE), so a repeat promotion of the same signup returns the same row.
        const linked = await getMembershipByAfterschoolRegId(reg.id);
        if (linked) return { membershipId: linked.id, existed: true };
        // 2) Legacy afterschool memberships created before the link column existed:
        //    fall back to a name + email match.
        const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
        const legacy = (await listMemberships()).find(m =>
          m.program === "afterschool" && norm(m.studentName) === norm(reg.childName) && norm(m.email) === norm(reg.email));
        if (legacy) return { membershipId: legacy.id, existed: true };
        const monthly = reg.monthlyAmountCents ?? (reg.planType === "4_5_day" ? 500_00 : 400_00);
        const planLabel = reg.planType === "4_5_day" ? "4-5 Day/Week" : "2-3 Day/Week";
        try {
          const { id } = await createMembership({
            studentName: reg.childName, parentName: reg.parentName, email: reg.email, phone: reg.phone,
            program: "afterschool", planLabel, monthlyAmountCents: monthly, afterschoolRegId: reg.id,
            // If this signup is already billed by a Stripe SUBSCRIPTION, link it so the
            // ledger charge sweeper skips it — never bill the same family twice (their
            // subscription keeps charging via Stripe; this membership is for the profile,
            // waivers, and belts only).
            stripeSubscriptionId: reg.stripeSubscriptionId || undefined,
          });
          return { membershipId: id, existed: false };
        } catch (e) {
          // 3) Concurrent double-submit: the other request won the UNIQUE index.
          //    Return its row instead of surfacing a duplicate-key error.
          const raced = await getMembershipByAfterschoolRegId(reg.id);
          if (raced) return { membershipId: raced.id, existed: true };
          throw e;
        }
      }),
    // Migration helper: active students (ZenPlanner import) who don't yet have a
    // membership record. Used by the bulk-add tool to create tuition + Financials
    // for the existing roster when cutting over from ZenPlanner. Matches on
    // name + (email or phone) so a same-name-different-family student is NOT
    // silently dropped: true duplicates are excluded, name collisions surface as
    // "needs review" for staff to decide.
    rosterCandidates: publicProcedure.query(async () => {
      const [students, memberships] = await Promise.all([getAllStudents(), listMemberships()]);
      const disp = membershipDisposition(memberships);
      return students
        .filter(s => (s.status ?? "").toLowerCase() !== "inactive")
        .map(s => ({ studentId: s.id, name: s.name, email: s.email, phone: s.phone, programs: s.programs, beltRank: s.beltRank, enrollmentDate: (s as { enrollmentDate?: string | null }).enrollmentDate ?? null, disposition: disp(s.name, s.email, s.phone) }))
        .filter(s => s.disposition !== "duplicate"); // hide true duplicates; keep create + review
    }),
    // Waivers a member has (martial-arts + afterschool), matched by lead/name/email.
    waivers: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => memberWaivers(input.id)),
    // Staff attests a signed waiver is on file (migration/legacy escape hatch). Records
    // an `attested-*` waiver row stamped with who/when, styled distinctly in the UI so
    // it is never mistaken for a drawn signature.
    attestWaiver: publicProcedure.input(z.object({ id: z.number().int().positive(), kind: z.enum(["martial_arts", "afterschool"]), note: z.string().max(500).optional() }))
      .mutation(async ({ input, ctx }) => {
        const m = await getMembership(input.id);
        if (!m) throw new Error("Membership not found.");
        const by = ctx.adminEmail ?? "admin";
        const today = new Date().toISOString().slice(0, 10);
        const label = input.kind === "afterschool" ? "After-School" : "Martial Arts";
        await createWaiver({
          leadId: m.leadId ?? null,
          parentName: m.parentName || m.studentName,
          email: m.email || "",
          phone: m.phone || "",
          students: JSON.stringify([{ name: m.studentName }]),
          signedName: by,
          signedDate: today,
          disclaimerText: `ATTESTED: ${label} waiver on file. Recorded by ${by} on ${today}.${input.note ? ` Note: ${input.note}` : ""}`,
          source: input.kind === "afterschool" ? "attested-afterschool" : "attested-mma",
        });
        return { ok: true };
      }),
    // Remove a waiver from a member — ONLY one without a real drawn signature
    // (an attestation, a legacy record, or a mistaken attach). A genuinely signed
    // waiver is a kept record and is refused here.
    removeWaiver: publicProcedure.input(z.object({ waiverId: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        const w = (await getAllWaivers()).find(x => x.id === input.waiverId);
        if (!w) throw new Error("Waiver not found.");
        if (w.signatureData) throw new Error("This waiver has a real signature on file and is kept as a record. It can't be removed here.");
        await deleteWaiver(input.waiverId);
        return { ok: true };
      }),
    // A prefilled signing link for the parent (email/iPad). Afterschool routes to the
    // existing waiver page; martial-arts to the new agreement page.
    generateWaiverLink: publicProcedure.input(z.object({ id: z.number().int().positive(), kind: z.enum(["martial_arts", "afterschool"]) }))
      .query(async ({ input, ctx }) => {
        const m = await getMembership(input.id);
        if (!m) throw new Error("Membership not found.");
        const proto = String((ctx.req.headers["x-forwarded-proto"] as string) || "https").split(",")[0];
        const host = ctx.req.headers.host || "tmatkd.com";
        // Send both key styles: /agreement reads studentName, /afterschool-waiver reads student.
        const params = new URLSearchParams({ studentName: m.studentName || "", student: m.studentName || "", parentName: m.parentName || "", email: m.email || "", phone: m.phone || "" }).toString();
        const path = input.kind === "afterschool" ? "/afterschool-waiver" : "/agreement";
        return { url: `${proto}://${host}${path}?${params}`, phone: m.phone || null, studentName: m.studentName || "" };
      }),
    // Belt status for a member (resolves the membership to a roster student). Returns
    // { linked:false } when there is no student record to attach belts to.
    beltForMember: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => {
        const studentId = await resolveStudentIdForMembership(input.id);
        if (!studentId) return { linked: false as const };
        const { getBeltStatus } = await import("./db");
        return { linked: true as const, studentId, status: await getBeltStatus(studentId) };
      }),
    // Full detail of one signed waiver (incl. signature image) for the view popup.
    waiverDetail: publicProcedure.input(z.object({ waiverId: z.number().int().positive() }))
      .query(async ({ input }) => {
        const w = (await getAllWaivers()).find(x => x.id === input.waiverId);
        if (!w) return null;
        return { id: w.id, source: w.source, signedName: w.signedName ?? null, signedDate: w.signedDate, signatureData: w.signatureData ?? null, disclaimerText: w.disclaimerText ?? null, pdfUrl: w.pdfUrl ?? null };
      }),
    // Bulk membership import with a DRY-RUN preview. dryRun:true returns the plan
    // (what would be created, per-row disposition + first charge date + errors,
    // and totals) WITHOUT writing anything. dryRun:false (default) executes only
    // the rows that resolve to "create" and records an importBatches audit row.
    // Safety: name+contact dedup (no silent drops), a tuition floor (no $0/junk
    // memberships), and needs-review rows block the run until staff choose.
    bulkCreate: publicProcedure.input(z.object({
      dryRun: z.boolean().optional(),
      members: z.array(z.object({
        studentId: z.number().int().optional(),
        studentName: z.string().min(1).max(255),
        parentName: z.string().max(255).optional(),
        email: z.string().email().optional(),
        phone: z.string().max(40).optional(),
        program: z.string().min(1).max(40),
        planLabel: z.string().max(80).optional(),
        monthlyAmountCents: z.number().int(),
        discountCents: z.number().int().min(0).optional(),
        billingDay: z.number().int().min(1).max(28).optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        paidThroughDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        reviewAction: z.enum(["create", "skip"]).optional(),
      })).min(1).max(500),
    })).mutation(async ({ input, ctx }) => {
      const MIN_TUITION = 2500, MAX_TUITION = 250000; // $25 floor, $2,500 ceiling
      const memberships = await listMemberships();
      const disp = membershipDisposition(memberships);
      // Track contacts created within THIS batch too, so two identical rows in one
      // submission don't both create.
      const batchSeen = new Map<string, Set<string>>();
      const seenKey = (name: string) => (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
      const contactKeys = (email?: string, phone?: string) => [email ? `e:${email.trim().toLowerCase()}` : "", phone ? `p:${phone.replace(/[^0-9]/g, "")}` : ""].filter(Boolean);

      const plan = input.members.map(mem => {
        const net = Math.max(0, mem.monthlyAmountCents - (mem.discountCents || 0));
        const errors: string[] = [];
        if (mem.monthlyAmountCents < MIN_TUITION) errors.push(`tuition below $${(MIN_TUITION / 100).toFixed(0)} floor`);
        if (mem.monthlyAmountCents > MAX_TUITION) errors.push("tuition above sane maximum");
        if (!mem.email && !mem.phone) errors.push("no email or phone (would be unbillable)");
        let disposition = disp(mem.studentName, mem.email, mem.phone);
        // within-batch check: a second row with the same name as one already slated
        // to create is either a duplicate (contact overlaps) or a name collision that
        // must be reviewed — never a silent second create.
        const nk = seenKey(mem.studentName);
        const cks = contactKeys(mem.email, mem.phone);
        const prior = batchSeen.get(nk);
        if (disposition !== "duplicate" && prior) disposition = cks.some(k => prior.has(k)) ? "duplicate" : "review";
        let action: "create" | "skip" | "needs_review" | "blocked";
        if (errors.length) action = "blocked";
        else if (disposition === "duplicate") action = "skip";
        else if (disposition === "review") action = mem.reviewAction === "create" ? "create" : mem.reviewAction === "skip" ? "skip" : "needs_review";
        else action = "create";
        if (action === "create") { if (!batchSeen.has(nk)) batchSeen.set(nk, new Set()); cks.forEach(k => batchSeen.get(nk)!.add(k)); }
        const firstCharge = firstChargeInfo(mem.startDate ?? null, mem.paidThroughDate ?? null, mem.billingDay ?? null);
        return { studentName: mem.studentName, disposition, action, netMonthlyCents: net, firstCharge, errors, mem };
      });

      const summary = {
        submitted: plan.length,
        create: plan.filter(p => p.action === "create").length,
        duplicates: plan.filter(p => p.disposition === "duplicate").length,
        needsReview: plan.filter(p => p.action === "needs_review").length,
        blocked: plan.filter(p => p.action === "blocked").length,
        netMonthlyCents: plan.filter(p => p.action === "create").reduce((a, p) => a + p.netMonthlyCents, 0),
      };
      const rows = plan.map(p => ({ studentName: p.studentName, disposition: p.disposition, action: p.action, netMonthlyCents: p.netMonthlyCents, firstCharge: p.firstCharge, errors: p.errors }));

      if (input.dryRun) return { dryRun: true as const, summary, rows };

      // Execute: refuse if any row still needs a human decision.
      if (plan.some(p => p.action === "needs_review")) throw new Error("Some rows need review (same name, different contact). Resolve them (create or skip) before importing.");
      const batchId = await createImportBatch({ kind: "zenplanner_memberships", actor: ctx.adminEmail ?? "admin" });
      let created = 0, skipped = 0;
      for (const p of plan) {
        if (p.action !== "create") { skipped++; continue; }
        const m = p.mem;
        await createMembership({
          studentName: m.studentName, parentName: m.parentName ?? null, email: m.email ?? null, phone: m.phone ?? null,
          program: m.program, planLabel: m.planLabel, monthlyAmountCents: m.monthlyAmountCents,
          discountCents: m.discountCents, discountNote: m.discountCents ? "Sibling discount" : undefined,
          billingDay: m.billingDay, startDate: m.startDate ?? null, paidThroughDate: m.paidThroughDate ?? null,
        });
        created++;
      }
      await completeImportBatch(batchId, { createdCount: created, skippedCount: skipped, needsReviewCount: 0 });
      return { dryRun: false as const, batchId, created, skipped };
    }),

    // Immutable payment history for a member (legacy imports + future real payments).
    paymentHistory: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => listMembershipPayments(input.id)),

    // Email (or re-email) a receipt for one recorded payment. Handles the "no email
    // on file / email it to them later" case: staff type/confirm the address here.
    resendReceipt: publicProcedure.input(z.object({ paymentId: z.number().int().positive(), email: z.string().email() }))
      .mutation(async ({ input }) => {
        const p = await getMembershipPayment(input.paymentId);
        if (!p) throw new Error("Payment not found.");
        const m = await getMembership(p.membershipId);
        await sendPaymentReceipt({
          email: input.email,
          amountCents: p.amountCents,
          description: p.note || `${m?.program ?? "Membership"} tuition`,
          paidOn: String(p.paidAt).slice(0, 10),
          payerName: m?.parentName || m?.studentName || null,
          referenceId: p.stripePaymentIntentId,
        });
        return { sent: true, email: input.email };
      }),

    // Profile photo for a member (resolves to the roster student).
    photo: publicProcedure.input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => {
        const studentId = await resolveStudentIdForMembership(input.id);
        if (!studentId) return { linked: false as const, photoUrl: null };
        return { linked: true as const, photoUrl: await getStudentPhoto(studentId) };
      }),

    // Import legacy payment history from ZenPlanner into the immutable ledger, and
    // advance each membership's paidThroughDate so the charge job never re-bills a
    // month already paid. dryRun:true previews (matched / unmatched / ambiguous /
    // duplicate) without writing. Idempotent on sourcePaymentId (re-run is a no-op).
    importLegacyPayments: publicProcedure.input(z.object({
      dryRun: z.boolean().optional(),
      rows: z.array(z.object({
        sourcePaymentId: z.string().min(1).max(120),
        membershipId: z.number().int().positive().optional(),
        studentName: z.string().max(255).optional(),
        email: z.string().max(255).optional(),
        phone: z.string().max(40).optional(),
        amountCents: z.number().int().min(1).max(250000),
        paidAt: z.string().min(8).max(30),
        paidThroughDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        note: z.string().max(500).optional(),
      })).min(1).max(2000),
    })).mutation(async ({ input, ctx }) => {
      const memberships = await listMemberships();
      const nName = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
      const nEmail = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
      const nPhone = (s: string | null | undefined) => (s ?? "").replace(/[^0-9]/g, "");
      const resolve = (row: { membershipId?: number; studentName?: string; email?: string; phone?: string }): { id?: number; reason?: "unmatched" | "ambiguous" } => {
        if (row.membershipId) return memberships.some(m => m.id === row.membershipId) ? { id: row.membershipId } : { reason: "unmatched" };
        const byName = memberships.filter(m => nName(m.studentName) === nName(row.studentName));
        if (byName.length === 0) return { reason: "unmatched" };
        const e = nEmail(row.email), p = nPhone(row.phone);
        if (byName.length === 1) {
          const only = byName[0];
          // If the row carries a contact, it must agree with the single name match —
          // otherwise it may be a different family's namesake; don't credit the wrong one.
          if ((e || p) && !((e && nEmail(only.email) === e) || (p && nPhone(only.phone) === p))) return { reason: "ambiguous" };
          return { id: only.id };
        }
        const narrowed = byName.filter(m => (e && nEmail(m.email) === e) || (p && nPhone(m.phone) === p));
        return narrowed.length === 1 ? { id: narrowed[0].id } : { reason: "ambiguous" };
      };
      const plan = input.rows.map(row => ({ row, ...resolve(row), dedupKey: `zp-pay:${row.sourcePaymentId}`.slice(0, 128) }));
      const ready = plan.filter(p => p.id);
      const unmatched = plan.filter(p => p.reason === "unmatched");
      const ambiguous = plan.filter(p => p.reason === "ambiguous");
      const totals = { rows: plan.length, ready: ready.length, unmatched: unmatched.length, ambiguous: ambiguous.length, amountCents: ready.reduce((a, p) => a + p.row.amountCents, 0) };
      if (input.dryRun) return {
        dryRun: true as const, totals,
        unmatched: unmatched.map(p => ({ sourcePaymentId: p.row.sourcePaymentId, studentName: p.row.studentName ?? null })),
        ambiguous: ambiguous.map(p => ({ sourcePaymentId: p.row.sourcePaymentId, studentName: p.row.studentName ?? null })),
      };
      if (unmatched.length || ambiguous.length) throw new Error("Some payment rows are unmatched or ambiguous. Resolve them before importing.");
      const batchId = await createImportBatch({ kind: "zenplanner_payments", actor: ctx.adminEmail ?? "admin" });
      let inserted = 0, duplicate = 0;
      for (const p of ready) {
        const paidAt = p.row.paidAt.length === 10 ? `${p.row.paidAt} 00:00:00` : p.row.paidAt;
        const ok = await insertMembershipPayment({ membershipId: p.id!, studentName: p.row.studentName ?? null, amountCents: p.row.amountCents, paidAt, method: "legacy", source: "zenplanner", paidThroughDate: p.row.paidThroughDate, importDedupKey: p.dedupKey, importBatchId: batchId, note: p.row.note ?? null });
        if (ok) { inserted++; await bumpMembershipPaidThrough(p.id!, p.row.paidThroughDate); } else duplicate++;
      }
      await completeImportBatch(batchId, { createdCount: inserted, skippedCount: duplicate, needsReviewCount: 0 });
      return { dryRun: false as const, batchId, inserted, duplicate };
    }),

    // Record an EXISTING signed waiver (paper / ZenPlanner) with its ORIGINAL signed
    // date + optional document link. Distinct from attestWaiver (which stamps today)
    // and from a live signature; tagged legacy-* so the UI shows the real date.
    importLegacyWaiver: publicProcedure.input(z.object({
      id: z.number().int().positive(),
      kind: z.enum(["martial_arts", "afterschool"]),
      originalSignedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      documentUrl: z.string().max(1024).optional(),
      signedName: z.string().max(255).optional(),
      note: z.string().max(500).optional(),
    })).mutation(async ({ input, ctx }) => {
      const m = await getMembership(input.id);
      if (!m) throw new Error("Membership not found.");
      const by = ctx.adminEmail ?? "admin";
      const today = new Date().toISOString().slice(0, 10);
      const label = input.kind === "afterschool" ? "After-School" : "Martial Arts";
      await createWaiver({
        leadId: m.leadId ?? null,
        parentName: m.parentName || m.studentName,
        email: m.email || "",
        phone: m.phone || "",
        students: JSON.stringify([{ name: m.studentName }]),
        signedName: input.signedName?.trim() || by,
        signedDate: input.originalSignedDate,
        pdfUrl: input.documentUrl?.trim() || null,
        disclaimerText: `LEGACY IMPORT: ${label} waiver originally signed on ${input.originalSignedDate}. Imported by ${by} on ${today}.${input.note ? ` Note: ${input.note}` : ""}`,
        source: input.kind === "afterschool" ? "legacy-afterschool" : "legacy-mma",
      });
      return { ok: true };
    }),

    // Save a student profile photo. Client sends a base64 data URL (camera capture
    // or file pick); we store it in Forge and save the URL on the student. Resolves
    // the membership to its roster student.
    setPhoto: publicProcedure.input(z.object({ id: z.number().int().positive(), dataUrl: z.string().min(16).max(12_000_000) }))
      .mutation(async ({ input }) => {
        const studentId = await resolveStudentIdForMembership(input.id);
        if (!studentId) throw new Error("No roster student is linked to this member, so a photo can't be attached yet.");
        const match = input.dataUrl.match(/^data:(image\/(png|jpe?g|webp));base64,(.+)$/i);
        if (!match) throw new Error("Unsupported image. Use a PNG, JPG, or WebP photo.");
        const contentType = match[1].toLowerCase();
        const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
        const buf = Buffer.from(match[3], "base64");
        if (buf.length < 64) throw new Error("That image looks empty. Try again.");
        if (buf.length > 8_000_000) throw new Error("Photo is too large (max ~8MB). Try again.");
        // Stable per-STUDENT key (not per membership) so a re-upload overwrites in
        // place instead of leaving orphaned files, and two memberships for one student
        // don't create two photos. Cache-bust the saved URL so the <img> refreshes.
        const { url } = await storagePut(`students/${studentId}/profile.${ext}`, buf, contentType);
        const bustedUrl = `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}`;
        await setStudentPhoto(studentId, bustedUrl);
        return { url: bustedUrl };
      }),
  }),

  // Billing charge cron — register / inspect the daily Heartbeat job that sweeps due
  // tuition charges. Safe to register while charging is OFF (the endpoint no-ops
  // until MEMBERSHIP_AUTOCHARGE_ENFORCE is on), so this can be wired ahead of go-live.
  billingCron: router({
    status: publicProcedure.query(async () => {
      try {
        const { jobs } = await listHeartbeatJobs("");
        const job = jobs.find(j => j.callbackPath === "/api/scheduled/membership-charges");
        return job
          ? { available: true, registered: true, cron: job.cronExpression, enabled: job.isEnable, nextExecutionAt: job.nextExecutionAt ?? null, taskUid: job.taskUid }
          : { available: true, registered: false };
      } catch (e) {
        // Heartbeat service unreachable (e.g. local dev without Forge keys).
        return { available: false, registered: false, error: (e as Error).message.slice(0, 200) };
      }
    }),
    register: publicProcedure.mutation(async () => {
      const { jobs } = await listHeartbeatJobs("");
      const existing = jobs.find(j => j.callbackPath === "/api/scheduled/membership-charges");
      if (existing) return { created: false, taskUid: existing.taskUid, cron: existing.cronExpression };
      // Daily at 14:00 UTC (~9-10am ET). The job itself is idempotent per charge and
      // no-ops while autocharge is off, so time-of-day is not critical.
      const { taskUid } = await createHeartbeatJob({
        name: "membership-charges",
        cron: "0 0 14 * * *",
        path: "/api/scheduled/membership-charges",
        method: "POST",
        description: "Daily sweep of due membership tuition charges (no-op unless MEMBERSHIP_AUTOCHARGE_ENFORCE=true).",
      }, "");
      // Also register the daily reconciliation (Stripe vs ledger, alert-only) if absent.
      let reconcileRegistered = jobs.some(j => j.callbackPath === "/api/scheduled/reconcile-billing");
      if (!reconcileRegistered) {
        try {
          await createHeartbeatJob({ name: "reconcile-billing", cron: "0 30 14 * * *", path: "/api/scheduled/reconcile-billing", method: "POST", description: "Daily Stripe-vs-ledger billing reconciliation (alert only)." }, "");
          reconcileRegistered = true;
        } catch { /* non-fatal; the charge cron is the critical one */ }
      }
      return { created: true, taskUid, cron: "0 0 14 * * *", reconcileRegistered };
    }),
  }),

  // Pro Shop specials — staff-managed promotions/offers with a shareable link and
  // a printable flyer. Informational (no payment/PII here); the linked pay page
  // still executes the charge. All endpoints are admin-gated by default-deny (only
  // the authed dashboard reads them today). If a public storefront ever needs
  // listActive, add just that path to PUBLIC_PATHS in server/_core/trpc.ts.
  specials: router({
    list: publicProcedure.query(async () => listSpecials()),
    listActive: publicProcedure.query(async () => listSpecials(true)),
    create: publicProcedure.input(z.object({
      title: z.string().min(1).max(160),
      description: z.string().max(2000).optional(),
      priceLabel: z.string().max(80).optional(),
      linkUrl: z.string().max(600).optional(),
      badge: z.string().max(40).optional(),
      sortOrder: z.number().int().optional(),
    })).mutation(async ({ input }) => ({ id: await insertSpecial(input) })),
    update: publicProcedure.input(z.object({
      id: z.number().int().positive(),
      title: z.string().min(1).max(160).optional(),
      description: z.string().max(2000).nullable().optional(),
      priceLabel: z.string().max(80).nullable().optional(),
      linkUrl: z.string().max(600).nullable().optional(),
      badge: z.string().max(40).nullable().optional(),
      sortOrder: z.number().int().optional(),
    })).mutation(async ({ input }) => { const { id, ...f } = input; await updateSpecial(id, f); return { ok: true }; }),
    setActive: publicProcedure.input(z.object({ id: z.number().int().positive(), active: z.boolean() }))
      .mutation(async ({ input }) => { await updateSpecial(input.id, { active: input.active ? 1 : 0 }); return { ok: true }; }),
  }),

  // Day camp signups ($60/day). Parent-facing createIntent/confirm are public;
  // list is admin-gated by default-deny.
  dayCamp: router({
    createIntent: publicProcedure.input(z.object({
      childName: z.string().min(1).max(255),
      parentName: z.string().min(1).max(255),
      email: z.string().email().nullable().optional(),
      phone: z.string().max(40).nullable().optional(),
      dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(30),
    })).mutation(async ({ input }) => {
      const amount = dayCampTotalCents(input.dates.length);
      const stripe = getStripe();
      const paymentIntent = await stripe.paymentIntents.create({
        amount, currency: "usd", payment_method_types: ["card"],
        ...(input.email ? { receipt_email: input.email } : {}),
        metadata: { product: "day_camp", childName: input.childName, parentName: input.parentName, email: input.email ?? "", dates: input.dates.join(", "), dayCount: String(input.dates.length) },
      });
      await insertDayCampSignup({ childName: input.childName, parentName: input.parentName, email: input.email ?? null, phone: input.phone ?? null, dates: input.dates, amountCents: amount, stripePaymentIntentId: paymentIntent.id });
      return { clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id, amount };
    }),
    confirm: publicProcedure.input(z.object({ paymentIntentId: z.string() })).mutation(async ({ input }) => {
      const stripe = getStripe();
      const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId);
      await markDayCampPaid(pi.id, pi.status);
      if (pi.status === "succeeded") {
        const s = await getDayCampSignupByPI(pi.id);
        const m = pi.metadata || {};
        void sendTelegramMessage(`☀️ <b>Day camp signup PAID</b>\n${m.childName || s?.childName} · ${m.dates || ""}\n$${(pi.amount / 100).toFixed(2)} · ${m.parentName || s?.parentName}`).catch(() => {});
        if (m.email) void sendReviewedEmail(m.email, "Your TMA day-camp signup is confirmed", `<div style="font-family:Arial,sans-serif;color:#1a2233;">Thanks ${m.parentName || ""}! ${m.childName || "Your child"} is signed up for day camp on <strong>${m.dates || "the selected day(s)"}</strong>. Total paid: $${(pi.amount / 100).toFixed(2)}. Morning drop-off. Questions? Call or text (770) 277-3009.</div>`).catch(() => {});
      }
      return { status: pi.status };
    }),
    list: publicProcedure.query(async () => getDayCampSignups()),
  }),

  // Global admin search (Cmd/Ctrl-K palette): find a lead, student, or afterschool
  // child fast across the many admin views. Server-side LIKE, small result cap.
  search: router({
    query: publicProcedure
      .input(z.object({ q: z.string().trim().min(1).max(100) }))
      .query(async ({ input }) => {
        const q = input.q;
        const [leadHits, studentHits, roster] = await Promise.all([
          searchLeads(q, 8),
          searchStudents(q),
          getRosterStudents(),
        ]);
        const needle = q.toLowerCase();
        const students = studentHits as Array<{ id: number; name: string; email: string | null; phone: string | null }>;
        return [
          ...leadHits.map(l => ({
            type: "lead" as const,
            id: l.id,
            title: l.kidName || l.parentName,
            subtitle: `${l.parentName}${l.pipelineStage ? ` · ${l.pipelineStage.replace(/_/g, " ")}` : ""}`,
            href: `/admin/leads?focus=lead:${l.id}`,
          })),
          ...students.slice(0, 8).map(s => ({
            type: "student" as const,
            id: s.id,
            title: s.name,
            subtitle: [s.email, s.phone].filter(Boolean).join(" · ") || "Student",
            href: `/admin/students`,
          })),
          ...roster
            .filter(r => `${r.childName} ${r.schoolName} ${r.phone ?? ""}`.toLowerCase().includes(needle))
            .slice(0, 8)
            .map(r => ({
              type: "roster" as const,
              id: r.id,
              title: r.childName,
              subtitle: `Afterschool · ${r.schoolName}`,
              href: `/admin/afterschool-roster`,
            })),
        ].slice(0, 24);
      }),
  }),

  // ─── After-School waiver only (2026-08-05) ────────────────────────────────
  // Standalone waiver signing (no registration questions / no payment) for a
  // parent who just needs to sign the After-School waiver + policies. Stamps a
  // signed PDF, stores it, and files it under the waivers system with source
  // "afterschool-waiver" (recordType form_only, so it never enters the call pile).
  afterschoolWaiver: router({
    submit: publicProcedure
      .input(z.object({
        parentName: z.string().min(1).max(255),
        email: z.string().email(),
        phone: z.string().min(1).max(40),
        studentName: z.string().min(1).max(255),
        signedRelationship: z.string().max(120).optional(),
        signedDate: z.string().min(1).max(40),
        waiverInitials: z.record(z.string(), z.string().max(6)),
        signaturePngDataUrl: z.string().min(1),
        agreedToGuidelines: z.literal(true),
        smsConsentText: z.string().max(2000).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;

        const pdfBytes = await buildAfterschoolWaiverPdf({
          parentName: input.parentName,
          studentName: input.studentName,
          signedRelationship: input.signedRelationship,
          signedDate: input.signedDate,
          waiverInitials: input.waiverInitials,
          signaturePngDataUrl: input.signaturePngDataUrl,
        });
        const pdfBuffer = Buffer.from(pdfBytes);

        let pdfUrl: string | null = null;
        try {
          const safe = input.studentName.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
          const key = `afterschool-waiver/${new Date().toISOString().slice(0, 10)}-${safe}-${Math.floor(Math.random() * 1e6)}.pdf`;
          const put = await storagePut(key, pdfBuffer, "application/pdf");
          pdfUrl = put.url;
        } catch (err) {
          console.error("[afterschool-waiver] PDF storage failed (continuing):", err);
        }

        let waiverId: number | undefined;
        try {
          const result = await submitWaiver({
            parentName: input.parentName,
            email: input.email,
            phone: input.phone,
            students: [{ name: input.studentName, dob: "" }],
            interests: ["afterschool"],
            signatureData: input.signaturePngDataUrl,
            signedName: input.parentName,
            signedDate: input.signedDate,
            disclaimerText: `After School Waiver & Policies\nStudent: ${input.studentName}\n\n${afterschoolWaiverPlainText()}`,
            source: "afterschool-waiver",
            recordType: "form_only",
            pdfUrl,
            ip: ip ? String(ip) : null,
            ...(input.smsConsentText ? { smsConsent: true, smsConsentText: input.smsConsentText } : {}),
          });
          waiverId = result.waiverId;
        } catch (err) {
          console.error("[afterschool-waiver] waiver record failed (continuing):", err);
        }

        void sendTelegramMessage(
          `📝 <b>After-school waiver signed</b>\n${input.parentName} · ${input.studentName}\n${adminLink("/admin/waivers")}`
        ).catch(() => {});
        void sendWaiverNotification({
          parentName: input.parentName,
          studentName: input.studentName,
          phone: input.phone,
          email: input.email,
          sourceLabel: "After-School Waiver",
        });

        return { success: true, pdfUrl, waiverId };
      }),
  }),

  // ─── Martial Arts Membership Agreement (TKD / KB / BJJ) ───────────────────
  // Standalone signing of the martial-arts membership agreement. Stamps a signed
  // PDF, stores it, and files it under waivers with source
  // "mma-membership-agreement". Reached via members.generateWaiverLink (/agreement).
  mmaAgreement: router({
    submit: publicProcedure
      .input(z.object({
        parentName: z.string().min(1).max(255),
        email: z.string().email(),
        phone: z.string().min(1).max(40),
        studentName: z.string().min(1).max(255),
        signedRelationship: z.string().max(120).optional(),
        signedDate: z.string().min(1).max(40),
        signaturePngDataUrl: z.string().min(1),
        agreedToTerms: z.literal(true),
      }))
      .mutation(async ({ input, ctx }) => {
        const ip = (ctx?.req as any)?.ip || (ctx?.req as any)?.headers?.["cf-connecting-ip"] || (ctx?.req as any)?.headers?.["x-forwarded-for"] || null;
        const pdfBytes = await buildMmaAgreementPdf({
          parentName: input.parentName, studentName: input.studentName,
          signedRelationship: input.signedRelationship, signedDate: input.signedDate,
          signaturePngDataUrl: input.signaturePngDataUrl,
        });
        let pdfUrl: string | null = null;
        try {
          const safe = input.studentName.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
          const key = `mma-agreement/${new Date().toISOString().slice(0, 10)}-${safe}-${Math.floor(Math.random() * 1e6)}.pdf`;
          const put = await storagePut(key, Buffer.from(pdfBytes), "application/pdf");
          pdfUrl = put.url;
        } catch (err) { console.error("[mma-agreement] PDF storage failed (continuing):", err); }

        let waiverId: number | undefined;
        try {
          const result = await submitWaiver({
            parentName: input.parentName, email: input.email, phone: input.phone,
            students: [{ name: input.studentName, dob: "" }],
            interests: ["martial_arts"],
            signatureData: input.signaturePngDataUrl,
            signedName: input.parentName, signedDate: input.signedDate,
            disclaimerText: `Martial Arts Membership Agreement\nStudent: ${input.studentName}\n\n${martialArtsAgreementPlainText()}`,
            source: "mma-membership-agreement",
            recordType: "form_only",
            pdfUrl, ip: ip ? String(ip) : null,
          });
          waiverId = result.waiverId;
        } catch (err) { console.error("[mma-agreement] waiver record failed (continuing):", err); }

        void sendTelegramMessage(`🥋 <b>Martial arts agreement signed</b>\n${input.parentName} · ${input.studentName}\n${adminLink("/admin/waivers")}`).catch(() => {});
        void sendWaiverNotification({ parentName: input.parentName, studentName: input.studentName, phone: input.phone, email: input.email, sourceLabel: "Martial Arts Agreement" });
        return { success: true, pdfUrl, waiverId };
      }),
  }),

  // ─── $99 3-Week Trial enrollments (2026-06-15) ────────────────────────────
  // "Add Trial Student" in the Students tab. createIntent makes a $99 Stripe
  // PaymentIntent (same path as camp) + a pending enrollment; the client pays via
  // PaymentElement; confirmPayment activates it, emails a receipt, and pings staff.
  trial: router({
    createIntent: publicProcedure
      .input(z.object({
        studentName: z.string().min(1).max(255),
        email: z.string().email().nullable().optional(),
        phone: z.string().max(20).nullable().optional(),
        programInterest: z.string().max(100).nullable().optional(),
        emergencyContact: z.string().max(255).nullable().optional(),
        startDate: z.string().min(1).max(20),   // YYYY-MM-DD
        testMode: z.boolean().optional(),        // charge 50 cents for a live test instead of $99
      }))
      .mutation(async ({ input }) => {
        const AMOUNT = input.testMode ? 50 : 9900;
        const start = new Date(input.startDate + "T12:00:00");
        const end = new Date(start.getTime() + 21 * 86400000);
        const endDate = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.create({
          amount: AMOUNT,
          currency: "usd",
          // Card only (card also surfaces Apple Pay + Google Pay in the Payment
          // Element). This removes Klarna / Affirm / Amazon Pay / Cash App that
          // Stripe's automatic payment methods would otherwise pull in.
          payment_method_types: ["card"],
          ...(input.email ? { receipt_email: input.email } : {}),
          metadata: { product: "3_week_99", studentName: input.studentName, email: input.email ?? "" },
        });
        const trialId = await createTrialEnrollment({
          studentName: input.studentName,
          email: input.email ?? null,
          phone: input.phone ?? null,
          programInterest: input.programInterest ?? null,
          emergencyContact: input.emergencyContact ?? null,
          productKey: "3_week_99",
          amountCents: AMOUNT,
          startDate: input.startDate,
          endDate,
          status: "pending",
          stripePaymentIntentId: paymentIntent.id,
          stripePaymentStatus: "pending",
        });
        return { clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id, trialId };
      }),

    confirmPayment: publicProcedure
      .input(z.object({ paymentIntentId: z.string() }))
      .mutation(async ({ input }) => {
        const stripe = getStripe();
        const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId);
        if (pi.status !== "succeeded") return { status: pi.status };

        const trial = await getTrialByPaymentIntent(input.paymentIntentId);
        if (!trial) return { status: pi.status };

        // Run side effects only on the first successful confirm (idempotent).
        if (trial.status !== "active") {
          await activateTrial(input.paymentIntentId, pi.status);
          // Link the paid trial to its CRM lead so it stops being a separate
          // silo from the pipeline. Only touches an EXISTING lead (no fabricated
          // placeholder leads) and never regresses a lead already past trial_paid.
          try {
            if (!trial.leadId && trial.email) {
              const lead = await getLeadByEmail(trial.email);
              if (lead) {
                await linkTrialLead(trial.id, lead.id);
                if (["new_lead", "contacted", "trial_scheduled"].includes(lead.pipelineStage)) {
                  await updateLeadStage(lead.id, "trial_paid", trial.amountCents);
                }
              }
            }
          } catch (e) { console.error("[trial] lead link failed:", e); }
          if (trial.email) {
            void sendTrialReceipt({
              email: trial.email,
              studentName: trial.studentName,
              amountCents: trial.amountCents,
              startDate: trial.startDate ?? "",
              endDate: trial.endDate ?? "",
            }).catch(() => {});
          }
          void sendTelegramMessage(
            `💳 New $99 3-week trial\n${trial.studentName}${trial.programInterest ? ` · ${trial.programInterest}` : ""}` +
            (trial.endDate ? `\nTrial ends ${trial.endDate}` : "") +
            `\n${adminLink("/admin/students")}`
          ).catch(() => {});
        }
        return { status: pi.status, trialId: trial.id };
      }),

    list: publicProcedure.query(async () => listTrialEnrollments()),
    setStatus: publicProcedure
      .input(z.object({ id: z.number().int().positive(), status: z.enum(["active", "converted", "expired", "canceled"]) }))
      .mutation(async ({ input }) => { await updateTrialStatus(input.id, input.status); return { success: true }; }),
    // Reschedule the first day. Recomputes the end date (start + 21) and resets
    // the end-of-trial reminder milestones so the 7/3/2/1-day pings track the new window.
    updateStartDate: publicProcedure
      .input(z.object({ id: z.number().int().positive(), startDate: z.string().min(1).max(20) }))
      .mutation(async ({ input }) => updateTrialStartDate(input.id, input.startDate)),
  }),

  // ─── Back to School $49 two-week special (online payment) ──────────────────
  // Families pick a program and pay $49 online for two weeks. The CRM lead is
  // created up front (tagged back_to_school_2026) so nothing is invisible even
  // if the confirm round-trip is lost; confirm then marks it paid, fires the
  // Meta purchase event, and pings staff. The amount is fixed server-side so
  // the client can never set the price.
  backToSchool: router({
    createIntent: publicProcedure
      .input(z.object({
        program: z.string().min(1).max(100),
        parentName: z.string().min(1).max(255),
        kidName: z.string().min(1).max(255),
        kidAge: z.string().max(20).nullable().optional(),
        phone: z.string().min(1).max(40),
        email: z.string().email().nullable().optional(),
        smsConsentText: z.string().min(1),
        utmSource: z.string().optional(),
        utmMedium: z.string().optional(),
        utmCampaign: z.string().optional(),
        utmContent: z.string().optional(),
        testMode: z.boolean().optional(), // charge 50 cents for a live test instead of $49
      }))
      .mutation(async ({ input, ctx }) => {
        const AMOUNT = input.testMode ? 50 : 4900;
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;
        const leadId = await createLead({
          parentName: input.parentName,
          kidName: input.kidName,
          kidAge: input.kidAge ?? "",
          programInterest: input.program,
          email: input.email ?? "",
          phone: input.phone,
          pipelineStage: "new_lead",
          recordType: "trial",
          additionalNotes: `Back to School Special: 2 weeks of ${input.program} for $${(AMOUNT / 100).toFixed(2)}. Online payment PENDING.`,
          tags: JSON.stringify(["back_to_school_2026"]),
          utmSource: input.utmSource,
          utmMedium: input.utmMedium,
          utmCampaign: input.utmCampaign,
          utmContent: input.utmContent,
          smsConsent: 1,
          smsConsentAt: new Date(),
          smsConsentIp: ip ? String(ip).slice(0, 64) : null,
          smsConsentText: input.smsConsentText,
        });
        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.create({
          amount: AMOUNT,
          currency: "usd",
          // Card only (card also surfaces Apple Pay + Google Pay in the Payment
          // Element). This removes Klarna / Affirm / Amazon Pay / Cash App that
          // Stripe's automatic payment methods would otherwise pull in.
          payment_method_types: ["card"],
          receipt_email: input.email ?? undefined,
          metadata: {
            product: "back_to_school_49",
            leadId: String(leadId),
            program: input.program,
            parentName: input.parentName,
            phone: input.phone,
          },
        });
        return { clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id, leadId };
      }),

    confirm: publicProcedure
      .input(z.object({ paymentIntentId: z.string() }))
      .mutation(async ({ input }) => {
        const stripe = getStripe();
        const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId);
        if (pi.status !== "succeeded") return { status: pi.status };

        const leadId = Number(pi.metadata?.leadId ?? 0);
        if (!leadId) return { status: pi.status };
        const lead = await getLeadById(leadId);
        if (!lead) return { status: pi.status };

        // Idempotent: side effects fire only on the first successful confirm.
        const currentTags = lead.tags ? (JSON.parse(lead.tags) as string[]) : [];
        if (!currentTags.includes("paid")) {
          await updateLeadTags(leadId, [...currentTags, "paid"]);
          await updateLeadNotes(
            leadId,
            `Back to School Special: PAID $${(pi.amount / 100).toFixed(2)} online on ${new Date().toLocaleString()}. Program: ${pi.metadata?.program ?? lead.programInterest}. 2 weeks.`
          );
          void firePurchaseEvent({ leadId, email: lead.email, phone: lead.phone, valueUsd: pi.amount / 100 });
          void sendTelegramMessage(
            `🎒 Back to School $49 PAID\n${lead.parentName}${lead.kidName ? ` (${lead.kidName})` : ""} · ${pi.metadata?.program ?? lead.programInterest}\n$${(pi.amount / 100).toFixed(2)}\n${adminLink("/admin/leads")}`
          ).catch(() => {});
          if (lead.email) void sendPaymentReceipt({ email: lead.email, amountCents: pi.amount, description: `Back to School Special (${pi.metadata?.program ?? lead.programInterest})`, payerName: lead.parentName || null, referenceId: pi.id }).catch(() => {});
        }
        return { status: pi.status, leadId };
      }),
  }),

  // ─── Christmas in July sale checkout (2026-07) ────────────────────────────
  // The cart has pro shop items, tuition bundles, sibling discounts, private
  // lessons and belt testing. The client sends ONLY raw selections (no prices);
  // the amount is recomputed here from shared/christmasPricing so a tampered
  // client cannot set its own price. Same module the client renders from, so
  // the displayed total and the charged total cannot drift.
  christmas: router({
    createIntent: publicProcedure
      .input(z.object({
        selections: z.object({
          quantities: z.record(z.string(), z.number()).optional(),
          maProgram: z.string().nullable().optional(),
          maDuration: z.union([z.literal(3), z.literal(6)]).nullable().optional(),
          afterschoolProgram: z.string().nullable().optional(),
          afterschoolDuration: z.union([z.literal(3), z.literal(6)]).nullable().optional(),
          afterschoolAdditionalKids: z.number().min(0).max(4).optional(),
          additionalKidNames: z.array(z.string().max(255)).max(4).optional(),
          privateLessons: z.boolean().optional(),
          beltTesting: z.boolean().optional(),
        }),
        studentName: z.string().min(1).max(255),
        parentName: z.string().min(1).max(255),
        phone: z.string().min(1).max(40),
        email: z.string().email().nullable().optional(),
        notes: z.string().max(2000).optional(),
        smsConsentText: z.string().min(1),
        utmSource: z.string().optional(),
        utmMedium: z.string().optional(),
        utmCampaign: z.string().optional(),
        utmContent: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // Hard server-side sale window. The client disables the button after the
        // sale ends, but never trust the client on a payment endpoint: reject any
        // charge attempt outside the sale window so no one is billed late.
        const SALE_CLOSES_AT = new Date("2026-07-19T00:00:00-04:00");
        if (new Date() >= SALE_CLOSES_AT) {
          throw new Error("The Christmas in July sale has ended. Please contact the school if you still need to place an order.");
        }
        // Authoritative amount. Never trust the client.
        const amountCents = computeOrderCents(input.selections);
        if (amountCents < 50) {
          throw new Error("Your cart is empty or below the minimum charge. Please select at least one item.");
        }
        if (amountCents > 1_000_000) {
          throw new Error("Order total is too large to process online. Please call the school.");
        }

        const summary = buildOrderSummary(input.selections, input.notes);
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;

        const programInterest = input.selections.afterschoolProgram
          ? "Afterschool"
          : input.selections.maProgram
            ? "Multiple Programs"
            : "Pro Shop";

        const leadId = await createLead({
          parentName: input.parentName,
          kidName: input.studentName,
          kidAge: "",
          programInterest,
          email: input.email ?? "",
          phone: input.phone,
          pipelineStage: "new_lead",
          recordType: "order",
          additionalNotes: `${summary}\n\nOnline payment PENDING ($${(amountCents / 100).toFixed(2)}).`,
          tags: JSON.stringify(["proshop_order", "christmas_july_2026"]),
          utmSource: input.utmSource,
          utmMedium: input.utmMedium,
          utmCampaign: input.utmCampaign,
          utmContent: input.utmContent,
          smsConsent: 1,
          smsConsentAt: new Date(),
          smsConsentIp: ip ? String(ip).slice(0, 64) : null,
          smsConsentText: input.smsConsentText,
        });

        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.create({
          amount: amountCents,
          currency: "usd",
          // Card only (card also surfaces Apple Pay + Google Pay in the Payment
          // Element). This removes Klarna / Affirm / Amazon Pay / Cash App that
          // Stripe's automatic payment methods would otherwise pull in.
          payment_method_types: ["card"],
          receipt_email: input.email ?? undefined,
          metadata: {
            product: "christmas_july_2026",
            leadId: String(leadId),
            parentName: input.parentName,
            phone: input.phone,
          },
        });

        return {
          clientSecret: paymentIntent.client_secret,
          paymentIntentId: paymentIntent.id,
          leadId,
          amountCents,
        };
      }),

    confirm: publicProcedure
      .input(z.object({ paymentIntentId: z.string() }))
      .mutation(async ({ input }) => {
        const stripe = getStripe();
        const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId);
        if (pi.status !== "succeeded") return { status: pi.status };

        const leadId = Number(pi.metadata?.leadId ?? 0);
        if (!leadId) return { status: pi.status };
        const lead = await getLeadById(leadId);
        if (!lead) return { status: pi.status };

        // Idempotent: side effects fire only on the first successful confirm.
        const currentTags = lead.tags ? (JSON.parse(lead.tags) as string[]) : [];
        if (!currentTags.includes("paid")) {
          await updateLeadTags(leadId, [...currentTags, "paid"]);
          const paidNote = (lead.additionalNotes ?? "").replace(
            /Online payment PENDING \(\$[\d.]+\)\./,
            `Online payment RECEIVED: $${(pi.amount / 100).toFixed(2)} on ${new Date().toLocaleString()}.`
          );
          await updateLeadNotes(leadId, paidNote);
          void firePurchaseEvent({ leadId, email: lead.email, phone: lead.phone, valueUsd: pi.amount / 100 });
          void sendProShopOrderNotification({ ...lead, additionalNotes: paidNote } as any).catch(() => {});
          void sendTelegramMessage(
            `🛍️ Christmas in July order PAID\n${lead.parentName}${lead.kidName ? ` (${lead.kidName})` : ""}\n$${(pi.amount / 100).toFixed(2)}\n${adminLink("/admin/leads")}`
          ).catch(() => {});
          if (lead.email) void sendPaymentReceipt({ email: lead.email, amountCents: pi.amount, description: "Christmas in July order", payerName: lead.parentName || null, referenceId: pi.id }).catch(() => {});
        }
        return { status: pi.status, leadId };
      }),
  }),

    // ─── After School Care registrations (2026-07-01) ─────────────────────────
  // Standalone Stripe checkout for After School Care one-time fees.
  // Families choose their plan (4-5 day or 2-3 day) and pay registration ($99),
  // uniform ($50), and supply fee ($65) upfront. No DB row needed — Stripe
  // metadata is the record. Staff is pinged on success via Telegram.
  afterschool: router({
    // Full enrollment intake: children, parents, pickup auth, about-the-child,
    // plan, and the signed waiver. Saves + emails the signed PDF FIRST (so the
    // legal record exists even if the family drops off at checkout), then
    // returns a Stripe PaymentIntent so the client can collect the one-time fees.
    submitIntake: publicProcedure
      .input(z.object({
        // children
        children: z.array(z.object({
          name: z.string().min(1).max(255),
          dob: z.string().max(40).optional(),
          gender: z.string().max(40).optional(),
        })).min(1).max(2),
        childrenAddress: z.string().max(300).optional(),
        // parents
        parentEmail: z.string().email(),
        primaryPhone: z.string().min(1).max(40),
        legalCustody: z.string().max(200).optional(),
        mother: z.object({
          name: z.string().max(255).optional(),
          phone: z.string().max(40).optional(),
          address: z.string().max(300).optional(),
          workPhone: z.string().max(40).optional(),
          cellPhone: z.string().max(40).optional(),
        }).optional(),
        father: z.object({
          name: z.string().max(255).optional(),
          phone: z.string().max(40).optional(),
          address: z.string().max(300).optional(),
          cellPhone: z.string().max(40).optional(),
        }).optional(),
        // pickup authorization
        pickupAuth: z.array(z.object({
          name: z.string().max(255),
          phone: z.string().max(40).optional(),
        })).max(3).default([]),
        custodialGuardianName: z.string().min(1).max(255),
        // about the child
        specialNeeds: z.string().max(2000).optional(),
        hadSeizures: z.boolean().default(false),
        hasTantrums: z.boolean().default(false),
        tantrumHandling: z.string().max(1000).optional(),
        pickupDays: z.array(z.string().max(12)).max(7).default([]),
        // plan + fees
        plan: z.enum(["4_5_day", "2_3_day"]),
        includeUniform: z.boolean().default(true),
        includeSupplyFee: z.boolean().default(true),
        earlyBird: z.boolean().default(false),
        startDate: z.string().max(40).optional(),
        // waiver
        waiverInitials: z.record(z.string(), z.string().max(6)),
        signedName: z.string().min(1).max(255),
        signedRelationship: z.string().max(120).optional(),
        signedDate: z.string().min(1).max(40),
        signaturePngDataUrl: z.string().min(1),
        smsConsentText: z.string().max(2000).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const ip = (ctx?.req as any)?.ip
          || (ctx?.req as any)?.headers?.["cf-connecting-ip"]
          || (ctx?.req as any)?.headers?.["x-forwarded-for"]
          || null;

        const planLabel = input.plan === "4_5_day" ? "4-5 Day/Week" : "2-3 Day/Week";
        const primaryStudent = input.children[0];

        // 1) Build the signed enrollment + waiver PDF.
        const pdfBytes = await buildAfterschoolIntakePdf({
          children: input.children,
          childrenAddress: input.childrenAddress,
          parentEmail: input.parentEmail,
          legalCustody: input.legalCustody,
          primaryPhone: input.primaryPhone,
          mother: input.mother,
          father: input.father,
          pickupAuth: input.pickupAuth,
          custodialGuardianName: input.custodialGuardianName,
          aboutChild: {
            specialNeeds: input.specialNeeds,
            hadSeizures: input.hadSeizures,
            hasTantrums: input.hasTantrums,
            tantrumHandling: input.tantrumHandling,
          },
          pickupDays: input.pickupDays,
          planLabel,
          includeUniform: input.includeUniform,
          includeSupplyFee: input.includeSupplyFee,
          earlyBird: input.earlyBird,
          startDate: input.startDate,
          waiverInitials: input.waiverInitials,
          signedName: input.signedName,
          signedRelationship: input.signedRelationship,
          signedDate: input.signedDate,
          signaturePngDataUrl: input.signaturePngDataUrl,
        });
        const pdfBuffer = Buffer.from(pdfBytes);
        const pdfBase64 = pdfBuffer.toString("base64");

        // 2) Store the signed PDF.
        let pdfUrl: string | null = null;
        try {
          const safe = primaryStudent.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
          const key = `afterschool/${new Date().toISOString().slice(0, 10)}-${safe}-${Math.floor(Math.random() * 1e6)}.pdf`;
          const put = await storagePut(key, pdfBuffer, "application/pdf");
          pdfUrl = put.url;
        } catch (err) {
          console.error("[afterschool] PDF storage failed (continuing):", err);
        }

        // 3) Record it under the waivers system (matches/creates the lead by email).
        let waiverId: number | undefined;
        try {
          const summary =
            `After School Enrollment + Waiver\n` +
            `Students: ${input.children.map(c => c.name + (c.dob ? ` (DOB ${c.dob})` : "")).join("; ")}\n` +
            `Plan: ${planLabel}\n` +
            `Pick-up days: ${input.pickupDays.join(", ") || "-"}\n` +
            `Custodial guardian: ${input.custodialGuardianName}\n\n` +
            afterschoolWaiverPlainText();
          const result = await submitWaiver({
            parentName: input.signedName,
            address: input.childrenAddress ?? null,
            email: input.parentEmail,
            phone: input.primaryPhone,
            students: input.children.map(c => ({ name: c.name, dob: c.dob ?? "" })),
            interests: ["afterschool"],
            signatureData: input.signaturePngDataUrl,
            signedName: input.signedName,
            signedDate: input.signedDate,
            disclaimerText: summary,
            source: "afterschool-registration",
            recordType: "enrolled",
            pdfUrl,
            ip: ip ? String(ip) : null,
            ...(input.smsConsentText ? { smsConsent: true, smsConsentText: input.smsConsentText } : {}),
          });
          waiverId = result.waiverId;
        } catch (err) {
          console.error("[afterschool] waiver record failed (continuing):", err);
        }

        // 4) Email the signed PDF to parent + staff (non-blocking).
        void sendAfterschoolIntake({
          parentEmail: input.parentEmail,
          parentName: input.signedName,
          studentName: primaryStudent.name,
          pdfBase64,
        });
        void sendTelegramMessage(
          `📝 <b>After School enrollment signed</b>\n${input.signedName} · ${primaryStudent.name}\nPlan: ${planLabel}\n${adminLink("/admin/waivers")}`
        ).catch(() => {});

        // 5) Create the Stripe PaymentIntent for the one-time fees.
        const REGISTRATION = 99_00;
        const UNIFORM = 50_00;
        const SUPPLY_FEE = 65_00;
        const MONTHLY = input.plan === "4_5_day" ? 500_00 : 400_00;
        const earlyBirdDiscount = input.earlyBird ? Math.round(MONTHLY * 0.5) : 0;
        let amount = REGISTRATION;
        if (input.includeUniform) amount += UNIFORM;
        if (input.includeSupplyFee) amount += SUPPLY_FEE;
        if (input.earlyBird) amount += earlyBirdDiscount;
        const stripe = getStripe();
        // If recurring tuition is configured for this plan, save the card to a
        // Stripe customer so the monthly subscription can charge it later. Gated:
        // no price env -> customerId null -> the PaymentIntent is unchanged.
        const tuitionOn = tuitionConfiguredFor(input.plan);
        const customerId = tuitionOn ? await ensureStripeCustomer(input.parentEmail, input.signedName) : null;
        const paymentIntent = await stripe.paymentIntents.create({
          amount,
          currency: "usd",
          // Card only (card also surfaces Apple Pay + Google Pay in the Payment
          // Element). This removes Klarna / Affirm / Amazon Pay / Cash App that
          // Stripe's automatic payment methods would otherwise pull in.
          payment_method_types: ["card"],
          receipt_email: input.parentEmail,
          // Save the card for the recurring subscription (only when configured).
          ...(customerId ? { customer: customerId, setup_future_usage: "off_session" as const } : {}),
          metadata: {
            product: "afterschool_registration",
            parentName: input.signedName,
            studentName: primaryStudent.name,
            email: input.parentEmail,
            phone: input.primaryPhone,
            plan: input.plan,
            includeUniform: String(input.includeUniform),
            includeSupplyFee: String(input.includeSupplyFee),
            earlyBird: String(input.earlyBird),
            earlyBirdDiscountCents: String(earlyBirdDiscount),
            startDate: input.startDate ?? "",
            waiverId: waiverId != null ? String(waiverId) : "",
            tuition: tuitionOn ? "1" : "0",
          },
        });

        return {
          clientSecret: paymentIntent.client_secret,
          paymentIntentId: paymentIntent.id,
          amount,
          earlyBirdDiscountCents: earlyBirdDiscount,
          pdfUrl,
          waiverId,
        };
      }),
    createIntent: publicProcedure
      .input(z.object({
        parentName: z.string().min(1).max(255),
        studentName: z.string().min(1).max(255),
        email: z.string().email().nullable().optional(),
        phone: z.string().max(20).nullable().optional(),
        plan: z.enum(["4_5_day", "2_3_day"]),
        includeUniform: z.boolean().default(true),
        includeSupplyFee: z.boolean().default(true),
        earlyBird: z.boolean().default(false),
        startDate: z.string().max(20).optional(),
      }))
      .mutation(async ({ input }) => {
        const REGISTRATION = 99_00;
        const UNIFORM = 50_00;
        const SUPPLY_FEE = 65_00;
        // Monthly tuition: 4-5 day = $500, 2-3 day = $400. Early bird = 50% off first month.
        const MONTHLY = input.plan === "4_5_day" ? 500_00 : 400_00;
        const earlyBirdDiscount = input.earlyBird ? Math.round(MONTHLY * 0.5) : 0;
        let amount = REGISTRATION;
        if (input.includeUniform) amount += UNIFORM;
        if (input.includeSupplyFee) amount += SUPPLY_FEE;
        if (input.earlyBird) amount += earlyBirdDiscount; // add discounted first month
        const stripe = getStripe();
        const paymentIntent = await stripe.paymentIntents.create({
          amount,
          currency: "usd",
          // Card only (card also surfaces Apple Pay + Google Pay in the Payment
          // Element). This removes Klarna / Affirm / Amazon Pay / Cash App that
          // Stripe's automatic payment methods would otherwise pull in.
          payment_method_types: ["card"],
          ...(input.email ? { receipt_email: input.email } : {}),
          metadata: {
            product: "afterschool_registration",
            parentName: input.parentName,
            studentName: input.studentName,
            email: input.email ?? "",
            phone: input.phone ?? "",
            plan: input.plan,
            includeUniform: String(input.includeUniform),
            includeSupplyFee: String(input.includeSupplyFee),
            earlyBird: String(input.earlyBird),
            earlyBirdDiscountCents: String(earlyBirdDiscount),
            startDate: input.startDate ?? "",
          },
        });
        return { clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id, amount, earlyBirdDiscountCents: earlyBirdDiscount };
      }),
    confirm: publicProcedure
      .input(z.object({ paymentIntentId: z.string() }))
      .mutation(async ({ input }) => {
        const stripe = getStripe();
        const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId);
        if (pi.status === "succeeded") {
          const m = pi.metadata || {};
          const planLabel = m.plan === "4_5_day" ? "4-5 Day/Week" : "2-3 Day/Week";
          const earlyBird = m.earlyBird === "true";
          const includeUniform = m.includeUniform === "true";
          const includeSupplyFee = m.includeSupplyFee === "true";
          const REGISTRATION = 99_00;
          const UNIFORM = 50_00;
          const SUPPLY_FEE = 65_00;
          const uniformFee = includeUniform ? UNIFORM : 0;
          const supplyFee = includeSupplyFee ? SUPPLY_FEE : 0;
          // Save to DB
          let registrationId = 0;
          try {
            const { insertAfterschoolRegistration } = await import('./db');
            registrationId = await insertAfterschoolRegistration({
              parentName: m.parentName || "",
              childName: m.studentName || "",
              childAge: null,
              email: m.email || "",
              phone: m.phone || "",
              planType: (m.plan as '4_5_day' | '2_3_day') || '4_5_day',
              registrationFee: REGISTRATION,
              uniformFee,
              supplyFee,
              earlyBird,
              totalAmountCents: pi.amount,
              stripePaymentIntentId: pi.id,
              stripePaymentStatus: pi.status,
              // Persist the waiver link carried in the PaymentIntent metadata so
              // the signed waiver + payment are one connected record, not two.
              waiverId: m.waiverId ? Number(m.waiverId) : null,
            });
          } catch (dbErr) {
            console.error('[Afterschool] DB insert failed:', dbErr);
          }

          // Recurring tuition: create the monthly subscription on the saved card.
          // Gated on tuition config + a customer/payment method on the PI, so it
          // is a no-op until Stripe prices are configured (behavior unchanged).
          if (registrationId && tuitionConfiguredFor(m.plan) && pi.customer && pi.payment_method) {
            await createAfterschoolSubscription({
              registrationId,
              plan: m.plan,
              customerId: typeof pi.customer === "string" ? pi.customer : pi.customer.id,
              paymentMethodId: typeof pi.payment_method === "string" ? pi.payment_method : pi.payment_method.id,
              startDate: m.startDate || null,
            }).catch((e) => console.error("[Afterschool] subscription create failed:", e));
          }
          // Send confirmation email
          if (m.email) {
            void sendAfterschoolConfirmation({
              parentName: m.parentName || "",
              childName: m.studentName || "",
              email: m.email,
              planType: (m.plan as '4_5_day' | '2_3_day') || '4_5_day',
              registrationFee: REGISTRATION,
              uniformFee,
              supplyFee,
              earlyBird,
              totalAmountCents: pi.amount,
            });
          }
          // Notify staff via Telegram
          void sendTelegramMessage(
            `🏫 <b>After School Care registration paid</b>\n` +
            `Parent: ${m.parentName || "—"}\n` +
            `Student: ${m.studentName || "—"}\n` +
            `Plan: ${planLabel}\n` +
            `Amount: $${(pi.amount / 100).toFixed(2)}\n` +
            `Email: ${m.email || "—"} · Phone: ${m.phone || "—"}` +
            (earlyBird ? "\n🎉 Early Bird (July 31 deadline)" : "")
          );
        }
        return { status: pi.status };
      }),
    // Paid after-school registrations, so they are visible in the dashboard
    // (Enrolled Families) instead of only existing in Stripe + the DB.
    listRegistrations: publicProcedure.query(async () => getAfterschoolRegistrations()),
  }),

  // ─── Afterschool Roster (2026-08-04) ──────────────────────────────────────
  roster: router({
    list: publicProcedure.query(async () => getRosterStudents()),
    add: publicProcedure
      .input(z.object({
        schoolName: z.string().min(1).max(100),
        childName: z.string().min(1).max(255),
        grade: z.string().max(20).nullable().optional(),
        groupLabel: z.string().max(50).nullable().optional(),
        phone: z.string().max(30).nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const id = await addRosterStudent(input);
        return { id };
      }),
    update: publicProcedure
      .input(z.object({
        id: z.number().int().positive(),
        schoolName: z.string().min(1).max(100).optional(),
        childName: z.string().min(1).max(255).optional(),
        grade: z.string().max(20).nullable().optional(),
        groupLabel: z.string().max(50).nullable().optional(),
        phone: z.string().max(30).nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const { id, ...params } = input;
        await updateRosterStudent(id, params);
        return { ok: true };
      }),
    remove: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        await removeRosterStudent(input.id);
        return { ok: true };
      }),
    removeSchool: publicProcedure
      .input(z.object({ schoolName: z.string().min(1).max(100) }))
      .mutation(async ({ input }) => {
        await removeRosterSchool(input.schoolName);
        return { ok: true };
      }),
    getAttendance: publicProcedure
      .input(z.object({ weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
      .query(async ({ input }) => getRosterAttendance(input.weekStart)),
    setAttendance: publicProcedure
      .input(z.object({
        rosterId: z.number().int().positive(),
        weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        dayIdx: z.number().int().min(0).max(4),
        which: z.enum(['in', 'out']),
        checked: z.boolean(),
      }))
      .mutation(async ({ input }) => {
        await upsertRosterAttendance(input.rosterId, input.weekStart, input.dayIdx, input.which, input.checked);
        return { ok: true };
      }),
  }),
  // ─── Invoices (2026-08-03) ────────────────────────────────────────────────
  // Per-customer invoice / paid-receipt generator. searchPayments pulls a
  // customer's TMA Stripe charges as line items; the dashboard lets staff edit
  // them and add payments made another way (ZenPlanner, cash) before generating
  // the branded PDF. NOTE: like the rest of the admin API this is a
  // publicProcedure gated only by the client password; the whole admin surface
  // should move to real server auth (tracked separately).
  invoices: router({
    searchPayments: publicProcedure
      .input(z.object({ query: z.string().min(2).max(120) }))
      .query(async ({ input }) => {
        const stripe = getStripe();
        const q = input.query.trim().toLowerCase();
        const gte = Math.floor(Date.now() / 1000) - 18 * 30 * 86400; // ~18 months
        const fmt = (created: number) =>
          new Date(created * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
        const desc = (c: any): string => {
          const md = c.metadata || {};
          if (md.selectedWeeks) return `Summer Camp - ${md.selectedWeeks}${md.programType ? ` (${md.programType})` : ""}`;
          if (md.product === "afterschool_registration") return `After School Registration${md.plan ? ` (${md.plan})` : ""}`;
          if (md.product === "3_week_99") return "3-Week Trial";
          if (md.product) return String(md.product).replace(/_/g, " ");
          return c.description || c.calculated_statement_descriptor || "Payment";
        };
        const names = new Map<string, number>();
        const emails = new Map<string, number>();
        const rows: { created: number; date: string; description: string; ref: string; amountCents: number }[] = [];
        let startingAfter: string | undefined;
        for (let page = 0; page < 6; page++) {
          const res = await stripe.charges.list({ limit: 100, created: { gte }, ...(startingAfter ? { starting_after: startingAfter } : {}) });
          for (const c of res.data) {
            if (c.status !== "succeeded" || c.refunded) continue;
            const md = (c.metadata || {}) as Record<string, string>;
            const name = c.billing_details?.name || md.camper1Name || md.studentName || md.parentName || "";
            const email = c.billing_details?.email || md.parentEmail || md.email || c.receipt_email || "";
            const hay = `${name} ${email} ${JSON.stringify(md)}`.toLowerCase();
            if (!hay.includes(q)) continue;
            if (name) names.set(name, (names.get(name) || 0) + 1);
            if (email) emails.set(email, (emails.get(email) || 0) + 1);
            rows.push({ created: c.created, date: fmt(c.created), description: desc(c), ref: "Card", amountCents: c.amount });
          }
          if (!res.has_more || res.data.length === 0) break;
          startingAfter = res.data[res.data.length - 1].id;
        }
        rows.sort((a, b) => a.created - b.created);
        const top = (m: Map<string, number>) => Array.from(m.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
        return {
          items: rows.map(({ created, ...r }) => r),
          suggestedBillTo: top(names),
          suggestedEmail: top(emails),
        };
      }),
    generate: publicProcedure
      .input(z.object({
        billTo: z.string().min(1).max(200),
        subtitle: z.string().max(120).optional(),
        invoiceNo: z.string().max(60).optional(),
        invoiceDate: z.string().max(60).optional(),
        status: z.string().max(60).optional(),
        notes: z.array(z.string().max(120)).max(6).optional(),
        items: z.array(z.object({
          date: z.string().max(40),
          description: z.string().max(120),
          ref: z.string().max(40).optional(),
          amountCents: z.number().int(),
        })).min(1).max(60),
      }))
      .mutation(async ({ input }) => {
        const bytes = await buildInvoicePdf({
          billTo: input.billTo,
          subtitle: input.subtitle,
          invoiceNo: input.invoiceNo || `TMA-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}`,
          invoiceDate: input.invoiceDate || new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" }),
          status: input.status,
          notes: input.notes,
          items: input.items,
        });
        return {
          base64: Buffer.from(bytes).toString("base64"),
          filename: `TMA-Invoice-${input.billTo.replace(/[^a-z0-9]+/gi, "-")}.pdf`,
        };
      }),
  }),

  // ─── Call Log (2026-06-11) ────────────────────────────────────────────────
  // Read-only view of Retell voice calls (inbound + outbound) captured by
  // /api/voice/retell-webhook. Powers /admin/call-log (Gmail-style list +
  // clickable transcript). Password-gated on the client like the rest of /admin.
  callLog: router({
    list: publicProcedure
      .input(z.object({
        limit: z.number().int().min(1).max(200).default(100),
        offset: z.number().int().min(0).default(0),
      }).optional())
      .query(async ({ input }) => listCallLogs(input?.limit ?? 100, input?.offset ?? 0)),

    get: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => getCallLog(input.id)),
  }),

  // Zen Planner money data (nightly export from the droplet). Member names and
  // balances: always require an admin session, even before ADMIN_AUTH_ENFORCE.
  money: router({
    notes: publicProcedure.input(z.object({ q: z.string().max(80).optional() }).optional()).query(async ({ ctx, input }) => {
      if (!ctx.isAdmin) throw new TRPCError({ code: "UNAUTHORIZED", message: "Admin login required" });
      return zpNotes(input?.q ?? "");
    }),
    addNote: publicProcedure.input(z.object({ person: z.string().min(1).max(160), note: z.string().min(1).max(2000), tag: z.string().max(30) })).mutation(async ({ ctx, input }) => {
      if (!ctx.isAdmin) throw new TRPCError({ code: "UNAUTHORIZED", message: "Admin login required" });
      // Arfa's own login saves confirmed notes; the shared studio login saves unconfirmed ones.
      return addZpNote(input.person, input.note, input.tag, ctx.adminEmail === NOTE_CONFIRMER ? "arfa" : "dashboard");
    }),
    confirmNote: publicProcedure.input(z.object({ id: z.number().int(), confirmed: z.boolean() })).mutation(async ({ ctx, input }) => {
      if (ctx.adminEmail !== NOTE_CONFIRMER) throw new TRPCError({ code: "FORBIDDEN", message: "Only Arfa can confirm notes" });
      return confirmZpNote(input.id, input.confirmed);
    }),
    whoami: publicProcedure.query(({ ctx }) => ({ canConfirm: ctx.adminEmail === NOTE_CONFIRMER })),
    removeNote: publicProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      if (!ctx.isAdmin) throw new TRPCError({ code: "UNAUTHORIZED", message: "Admin login required" });
      return removeZpNote(input.id);
    }),
    overview: publicProcedure.query(async ({ ctx }) => {
      if (!ctx.isAdmin) throw new TRPCError({ code: "UNAUTHORIZED", message: "Admin login required" });
      return zpOverview();
    }),
    reports: publicProcedure.query(async ({ ctx }) => {
      if (!ctx.isAdmin) throw new TRPCError({ code: "UNAUTHORIZED", message: "Admin login required" });
      return latestZpReports();
    }),
    findMember: publicProcedure
      .input(z.object({ q: z.string().min(2).max(80) }))
      .query(async ({ ctx, input }) => {
        if (!ctx.isAdmin) throw new TRPCError({ code: "UNAUTHORIZED", message: "Admin login required" });
        return zpFindMember(input.q);
      }),
  }),
});
export type AppRouter = typeof appRouter;
