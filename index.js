import "dotenv/config";
import cors from "cors";
import helmet from "helmet";
import { corsOptions } from "./lib/cors.js";
import { securityHeaders } from "./lib/securityHeaders.js";
import express from "express";
import { changeItemUnit, createItem, deleteItem, getItemById, getItemProductionTree, getItems, updateItem } from "./api-functions/items.js";
import {
  deleteItemPhoto,
  getItemPhoto,
  getItemPhotoThumb,
  uploadItemPhoto,
} from "./api-functions/itemPhotos.js";
import { createBatch, getBatchById, getBatches, updateBatchPhase, cancelBatch, completeBatch } from "./api-functions/batches.js";
import { saveBatchComponentProgress } from "./api-functions/batchProgress.js";
import {
  createRouterPhaseTemplate,
  deleteRouterPhaseTemplate,
  getRouterPhaseTemplates,
  updateRouterPhaseTemplate,
} from "./api-functions/routerPhases.js";
import {
  createRouter,
  deleteRouter,
  getRouter,
  listRouters,
  updateRouter,
} from "./api-functions/clientRouters.js";
import {
  createVendor,
  deleteVendor,
  getVendors,
  updateVendor,
} from "./api-functions/vendors.js";
import { createTag, deleteTag, getTags, updateTag } from "./api-functions/tags.js";
import {
  getInventoryList,
  getItemInventory,
  updateItemInventory,
  updateItemInventoryGoal,
} from "./api-functions/inventory.js";
import {
  createInventoryTransaction,
  listInventoryTransactions,
} from "./api-functions/inventoryTransactions.js";
import {
  createPurchaseLot,
  deletePurchaseLot,
  getPurchaseLotsForItem,
} from "./api-functions/purchaseLots.js";
import { getMe, login, logout, register } from "./api-functions/auth.js";
import { forgotPassword, resetPassword } from "./api-functions/passwordReset.js";
import { createCheckout, createPortal } from "./api-functions/billing.js";
import { createClientUser, getClient } from "./api-functions/clients.js";
import { listClients } from "./api-functions/admin.js";
import {
  getAdminCustomer,
  listAdminCustomers,
} from "./api-functions/adminCustomers.js";
import {
  getAdminCustomerActivity,
  listAdminActivity,
} from "./api-functions/adminActivity.js";
import {
  createFeedback,
  listAdminFeedback,
  updateAdminFeedbackStatus,
} from "./api-functions/feedback.js";
import { captureServerErrors } from "./lib/activityLog.js";
import { auditAdminRequests } from "./lib/adminAudit.js";
import { listAdminAudit } from "./api-functions/adminAudit.js";
import { getAdminCustomerBilling } from "./api-functions/adminBilling.js";
import {
  extendCustomerGrace,
  resendMemberInvite,
  sendMemberPasswordReset,
  setCustomerActive,
  setMemberActive,
} from "./api-functions/adminAccountActions.js";
import {
  endImpersonation,
  startImpersonation,
} from "./api-functions/adminImpersonation.js";
import { stripeWebhook } from "./api-functions/stripeWebhook.js";
import {
  applyOnboardingTemplate,
  getOnboardingStatus,
  getOnboardingTemplates,
} from "./api-functions/onboarding.js";
import { requireAuth, requirePlatformAdmin } from "./lib/auth.js";
import {
  requireActiveSubscription,
  requireReadableSubscription,
  requireAdminOrFounder,
  requireFounder,
} from "./lib/billing.js";
import { pool } from "./lib/db.js";

export { pool };

const app = express();
app.use(helmet(securityHeaders));
app.use(cors(corsOptions));

// Stripe webhooks need the raw body for signature verification.
app.post(
  "/api/stripe/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhook
);

app.use(express.json());
app.use(captureServerErrors);
app.use(auditAdminRequests);

app.post("/api/auth/login", login);
app.post("/api/auth/register", register);
app.post("/api/auth/forgot-password", forgotPassword);
app.post("/api/auth/reset-password", resetPassword);
app.post("/api/auth/logout", requireAuth, logout);
app.get("/api/auth/me", requireAuth, getMe);
app.post("/api/feedback", requireAuth, createFeedback);

app.get("/api/onboarding/templates", requireAuth, getOnboardingTemplates);
app.get("/api/onboarding/status", requireAuth, getOnboardingStatus);
app.post(
  "/api/onboarding/apply",
  requireAuth,
  requireFounder,
  applyOnboardingTemplate
);

app.post("/api/billing/checkout", requireAuth, requireFounder, createCheckout);
app.post("/api/billing/portal", requireAuth, requireFounder, createPortal);

app.get(
  "/api/admin/clients",
  requireAuth,
  requirePlatformAdmin,
  listClients
);
app.get(
  "/api/admin/customers",
  requireAuth,
  requirePlatformAdmin,
  listAdminCustomers
);
app.get(
  "/api/admin/customers/:id/activity",
  requireAuth,
  requirePlatformAdmin,
  getAdminCustomerActivity
);
app.get(
  "/api/admin/customers/:id/billing",
  requireAuth,
  requirePlatformAdmin,
  getAdminCustomerBilling
);
app.post(
  "/api/admin/customers/:id/users/:userId/impersonate",
  requireAuth,
  requirePlatformAdmin,
  startImpersonation
);
app.post(
  "/api/admin/impersonation/end",
  requireAuth,
  endImpersonation
);
app.post(
  "/api/admin/customers/:id/users/:userId/password-reset",
  requireAuth,
  requirePlatformAdmin,
  sendMemberPasswordReset
);
app.post(
  "/api/admin/customers/:id/users/:userId/invite",
  requireAuth,
  requirePlatformAdmin,
  resendMemberInvite
);
app.post(
  "/api/admin/customers/:id/users/:userId/active",
  requireAuth,
  requirePlatformAdmin,
  setMemberActive
);
app.post(
  "/api/admin/customers/:id/active",
  requireAuth,
  requirePlatformAdmin,
  setCustomerActive
);
app.post(
  "/api/admin/customers/:id/grace",
  requireAuth,
  requirePlatformAdmin,
  extendCustomerGrace
);
app.get(
  "/api/admin/customers/:id",
  requireAuth,
  requirePlatformAdmin,
  getAdminCustomer
);
app.get(
  "/api/admin/activity",
  requireAuth,
  requirePlatformAdmin,
  listAdminActivity
);
app.get(
  "/api/admin/audit",
  requireAuth,
  requirePlatformAdmin,
  listAdminAudit
);
app.get(
  "/api/admin/feedback",
  requireAuth,
  requirePlatformAdmin,
  listAdminFeedback
);
app.patch(
  "/api/admin/feedback/:id",
  requireAuth,
  requirePlatformAdmin,
  updateAdminFeedbackStatus
);

app.get("/api/client", requireAuth, requireReadableSubscription, getClient);
app.post(
  "/api/client/users",
  requireAuth,
  requireActiveSubscription,
  requireFounder,
  createClientUser
);

app.get("/api/items", requireAuth, requireReadableSubscription, getItems);
app.get(
  "/api/inventory",
  requireAuth,
  requireReadableSubscription,
  getInventoryList
);
app.get(
  "/api/items/:id/production-tree",
  requireAuth,
  requireReadableSubscription,
  getItemProductionTree
);
app.get("/api/items/:id", requireAuth, requireReadableSubscription, getItemById);
app.get(
  "/api/items/:id/photo/thumb",
  requireAuth,
  requireReadableSubscription,
  getItemPhotoThumb
);
app.get(
  "/api/items/:id/photo",
  requireAuth,
  requireReadableSubscription,
  getItemPhoto
);
app.post(
  "/api/items/:id/photo",
  requireAuth,
  requireActiveSubscription,
  uploadItemPhoto
);
app.delete(
  "/api/items/:id/photo",
  requireAuth,
  requireActiveSubscription,
  deleteItemPhoto
);
app.get(
  "/api/items/:id/inventory",
  requireAuth,
  requireReadableSubscription,
  getItemInventory
);
app.put(
  "/api/items/:id/inventory",
  requireAuth,
  requireActiveSubscription,
  updateItemInventory
);
app.put(
  "/api/items/:id/inventory/goal",
  requireAuth,
  requireActiveSubscription,
  requireAdminOrFounder,
  updateItemInventoryGoal
);
app.get(
  "/api/items/:id/inventory/transactions",
  requireAuth,
  requireReadableSubscription,
  listInventoryTransactions
);
app.post(
  "/api/items/:id/inventory/transactions",
  requireAuth,
  requireActiveSubscription,
  createInventoryTransaction
);
app.get(
  "/api/items/:id/purchase-lots",
  requireAuth,
  requireReadableSubscription,
  getPurchaseLotsForItem
);
app.post(
  "/api/items/:id/purchase-lots",
  requireAuth,
  requireActiveSubscription,
  createPurchaseLot
);
app.delete(
  "/api/items/:id/purchase-lots/:lotId",
  requireAuth,
  requireActiveSubscription,
  deletePurchaseLot
);
app.post("/api/items", requireAuth, requireActiveSubscription, createItem);
app.post(
  "/api/items/:id/change-unit",
  requireAuth,
  requireActiveSubscription,
  changeItemUnit
);
app.put("/api/items/:id", requireAuth, requireActiveSubscription, updateItem);
app.delete("/api/items/:id", requireAuth, requireActiveSubscription, deleteItem);

app.get("/api/batches", requireAuth, requireReadableSubscription, getBatches);
app.get(
  "/api/batches/:id",
  requireAuth,
  requireReadableSubscription,
  getBatchById
);
app.post("/api/batches", requireAuth, requireActiveSubscription, createBatch);
app.put(
  "/api/batches/:id/components/:componentId/progress",
  requireAuth,
  requireActiveSubscription,
  saveBatchComponentProgress
);
app.post(
  "/api/batches/:id/cancel",
  requireAuth,
  requireActiveSubscription,
  cancelBatch
);
app.post(
  "/api/batches/:id/complete",
  requireAuth,
  requireActiveSubscription,
  completeBatch
);
app.patch(
  "/api/batches/:id/phases/:phaseId",
  requireAuth,
  requireActiveSubscription,
  updateBatchPhase
);

app.get(
  "/api/router-phase-templates",
  requireAuth,
  requireReadableSubscription,
  getRouterPhaseTemplates
);
app.post(
  "/api/router-phase-templates",
  requireAuth,
  requireActiveSubscription,
  createRouterPhaseTemplate
);
app.put(
  "/api/router-phase-templates/:id",
  requireAuth,
  requireActiveSubscription,
  updateRouterPhaseTemplate
);
app.delete(
  "/api/router-phase-templates/:id",
  requireAuth,
  requireActiveSubscription,
  deleteRouterPhaseTemplate
);

app.get("/api/routers", requireAuth, requireReadableSubscription, listRouters);
app.post("/api/routers", requireAuth, requireActiveSubscription, createRouter);
app.get(
  "/api/routers/:id",
  requireAuth,
  requireReadableSubscription,
  getRouter
);
app.put(
  "/api/routers/:id",
  requireAuth,
  requireActiveSubscription,
  updateRouter
);
app.delete(
  "/api/routers/:id",
  requireAuth,
  requireActiveSubscription,
  deleteRouter
);

app.get("/api/vendors", requireAuth, requireReadableSubscription, getVendors);
app.post("/api/vendors", requireAuth, requireActiveSubscription, createVendor);
app.put("/api/vendors/:id", requireAuth, requireActiveSubscription, updateVendor);
app.delete(
  "/api/vendors/:id",
  requireAuth,
  requireActiveSubscription,
  deleteVendor
);

app.get("/api/tags", requireAuth, requireReadableSubscription, getTags);
app.post("/api/tags", requireAuth, requireActiveSubscription, createTag);
app.patch("/api/tags/:id", requireAuth, requireActiveSubscription, updateTag);
app.delete("/api/tags/:id", requireAuth, requireActiveSubscription, deleteTag);

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// Vercel: the default export IS the handler — no listen() needed
export default app;

// Local dev: bind a port as usual
if (!process.env.VERCEL) {
  const port = Number(process.env.PORT ?? 3001);
  const server = app.listen(port, () => {
    console.log(`Server listening on http://localhost:${port}`);
  });

  const shutdown = (signal) => {
    console.log(`Received ${signal}, closing server and database pool…`);
    server.close(() => {
      void pool.end().then(() => process.exit(0));
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
