/** solidtime (time tracking). Its keys can't be limited, so every limit is in this proxy. */
import { z } from "zod";
import { type AppModule, type Operation, SafeError } from "../types";

interface Me {
	organization: { id: string; name: string; currency: string };
	/** Your member ID. Time is always limited to it, so teammates' time is never returned. */
	memberId: string;
}

const id = z.uuid();
const timestamp = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "Use UTC like 2026-01-31T00:00:00Z")
	.describe("UTC, like 2026-01-31T00:00:00Z. Convert from the time zone in get_account.");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-31");
const page = z.number().int().min(1).max(1000).default(1);

const filters = {
	start: timestamp,
	end: timestamp,
	client_ids: z.array(id).min(1).max(50).optional(),
	project_ids: z.array(id).min(1).max(50).optional(),
	billable: z.boolean().optional(),
};

const pick = (source: any, fields: readonly string[]) =>
	Object.fromEntries(fields.filter((field) => source?.[field] !== undefined).map((field) => [field, source[field]]));
const list = (answer: any, fields: readonly string[]) => ({
	items: (answer.data ?? []).map((item: any) => pick(item, fields)),
	...(answer.meta ? { meta: pick(answer.meta, ["current_page", "last_page", "total"]) } : {}),
});

const ENTRY = ["id", "start", "end", "duration", "description", "project_id", "task_id", "tags", "billable", "type"];
const INVOICE = ["id", "reference", "recipient", "invoice_recipient_id", "status", "date", "due_at", "paid_date"];
const INVOICE_DETAIL = [
	"id", "reference", "status", "currency", "date", "due_at", "paid_date", "billing_period_start",
	"billing_period_end", "invoice_recipient_id", "tax_rate", "discount_type", "discount_amount",
];
const INVOICE_LINE = ["name", "description", "unit_price", "quantity"];
const invoiceDetail = (invoice: any) => ({
	...pick(invoice, INVOICE_DETAIL),
	recipient: invoice.recipient?.name,
	lines: (invoice.entries ?? []).map((line: any) => pick(line, INVOICE_LINE)),
});

const operations: Record<string, Operation<Me>> = {
	get_account: {
		kind: "read",
		title: "Get account basics",
		description: "Time zone, first day of the week, organization name and currency. Call this before working out dates.",
		input: z.object({}),
		routes: ["GET /users/me"],
		run: async (_, call, me) => ({
			...pick((await call("GET /users/me")).data, ["timezone", "week_start"]),
			organization: me.organization.name,
			currency: me.organization.currency,
		}),
	},
	list_time_entries: {
		kind: "read",
		title: "List time entries",
		description: "The owner's own time entries that start in a period, newest first. Duration is in seconds. If meta.total is higher than the number returned, call again with offset.",
		input: z.object({
			...filters,
			limit: z.number().int().min(1).max(500).default(100),
			offset: z.number().int().min(0).default(0),
		}),
		routes: ["GET /organizations/{organization}/time-entries"],
		run: async (args, call, me) =>
			list(
				await call("GET /organizations/{organization}/time-entries", {
					params: { organization: me.organization.id },
					query: { ...args, member_id: me.memberId },
				}),
				ENTRY,
			),
	},
	summarize_time: {
		kind: "read",
		title: "Total up time",
		description: "Totals of the owner's own time in a period, optionally grouped. seconds / 3600 = hours. cost is in cents.",
		input: z.object({
			...filters,
			group: z.enum(["client", "project", "task", "day", "week", "month", "billable", "description", "tag"]).optional(),
			sub_group: z.enum(["client", "project", "task", "day", "week", "month", "billable", "description", "tag"]).optional(),
		}),
		routes: ["GET /organizations/{organization}/time-entries/aggregate"],
		run: async (args, call, me) =>
			(
				await call("GET /organizations/{organization}/time-entries/aggregate", {
					params: { organization: me.organization.id },
					query: { ...args, member_id: me.memberId },
				})
			).data,
	},
	get_running_timer: {
		kind: "read",
		title: "Get the running timer",
		description: "The owner's running time entry, or null when no timer is running.",
		input: z.object({}),
		routes: ["GET /users/me/time-entries/active"],
		run: async (_, call, me) => {
			try {
				const { data } = await call("GET /users/me/time-entries/active");
				// This solidtime route spans organizations. Only show the chosen one.
				return { running: data?.organization_id === me.organization.id ? pick(data, ENTRY) : null };
			} catch (error) {
				if (error instanceof SafeError && error.status === 404) return { running: null };
				throw error;
			}
		},
	},
	list_projects: {
		kind: "read",
		title: "List projects",
		description: "Projects with their client and rate. billable_rate is in cents per hour. Times are in seconds.",
		input: z.object({ page, archived: z.enum(["true", "false", "all"]).default("false") }),
		routes: ["GET /organizations/{organization}/projects"],
		run: async (args, call, me) =>
			list(
				await call("GET /organizations/{organization}/projects", { params: { organization: me.organization.id }, query: args }),
				["id", "name", "client_id", "is_archived", "is_billable", "billable_rate", "estimated_time", "spent_time"],
			),
	},
	list_clients: {
		kind: "read",
		title: "List clients",
		description: "Client names and IDs.",
		input: z.object({ page, archived: z.enum(["true", "false", "all"]).default("false") }),
		routes: ["GET /organizations/{organization}/clients"],
		run: async (args, call, me) =>
			list(
				await call("GET /organizations/{organization}/clients", { params: { organization: me.organization.id }, query: args }),
				["id", "name", "is_archived"],
			),
	},
	list_tasks: {
		kind: "read",
		title: "List tasks",
		description: "Task names and the project each belongs to.",
		input: z.object({ page, project_id: id.optional(), done: z.enum(["true", "false", "all"]).default("false") }),
		routes: ["GET /organizations/{organization}/tasks"],
		run: async (args, call, me) =>
			list(
				await call("GET /organizations/{organization}/tasks", { params: { organization: me.organization.id }, query: args }),
				["id", "name", "project_id", "is_done", "estimated_time", "spent_time"],
			),
	},
	list_tags: {
		kind: "read",
		title: "List tags",
		description: "Tag names and IDs.",
		input: z.object({ page }),
		routes: ["GET /organizations/{organization}/tags"],
		run: async (args, call, me) =>
			list(
				await call("GET /organizations/{organization}/tags", { params: { organization: me.organization.id }, query: args }),
				["id", "name"],
			),
	},
	list_invoices: {
		kind: "read",
		title: "List invoices",
		description: "Invoice references, recipients, dates and status.",
		input: z.object({ page, status: z.enum(["draft", "sent", "paid", "cancelled"]).optional() }),
		routes: ["GET /organizations/{organization}/invoices"],
		run: async (args, call, me) =>
			list(
				await call("GET /organizations/{organization}/invoices", { params: { organization: me.organization.id }, query: args }),
				INVOICE,
			),
	},
	get_invoice: {
		kind: "read",
		title: "Get one invoice",
		description: "One invoice's dates, status and lines. unit_price is in cents. Addresses, tax numbers, bank details and notes are left out.",
		input: z.object({ invoice_id: id }),
		routes: ["GET /organizations/{organization}/invoices/{invoice}"],
		run: async (args, call, me) =>
			invoiceDetail(
				(
					await call("GET /organizations/{organization}/invoices/{invoice}", {
						params: { organization: me.organization.id, invoice: args.invoice_id },
					})
				).data,
			),
	},
	create_time_entry: {
		kind: "change",
		title: "Add a time entry",
		description: "Adds one finished time entry for the owner.",
		input: z.object({
			start: timestamp,
			end: timestamp,
			billable: z.boolean(),
			description: z.string().max(5000).optional(),
			project_id: id.optional(),
			task_id: id.optional(),
			tags: z.array(id).max(50).optional(),
		}),
		routes: ["POST /organizations/{organization}/time-entries"],
		run: async (args, call, me) =>
			pick(
				(
					await call("POST /organizations/{organization}/time-entries", {
						params: { organization: me.organization.id },
						body: { ...args, member_id: me.memberId },
					})
				).data,
				ENTRY,
			),
	},
	create_draft_invoice: {
		kind: "change",
		title: "Make a draft invoice",
		description: "Makes one draft invoice for the owner to check and send in solidtime. It can't send, change or delete an invoice, and calling it twice makes two. Look at list_invoices first for the next reference. Seller details come from the owner's solidtime invoice settings. It sets no tax, discount or bank details: say so to the owner. unit_price is in cents.",
		input: z.object({
			invoice_recipient_id: id.describe("From list_invoices, on an earlier invoice to the same client"),
			reference: z.string().min(1).max(100),
			date: day,
			due_at: day.optional(),
			billing_period_start: day.optional(),
			billing_period_end: day.optional(),
			lines: z
				.array(
					z.object({
						name: z.string().min(1).max(255),
						description: z.string().max(5000).optional(),
						unit_price: z.number().int().min(0),
						quantity: z.number().min(0).max(100_000),
					}),
				)
				.min(1)
				.max(100),
		}),
		routes: ["GET /organizations/{organization}/invoice-settings", "POST /organizations/{organization}/invoices"],
		run: async ({ lines, ...args }, call, me) => {
			const params = { organization: me.organization.id };
			const settings = (await call("GET /organizations/{organization}/invoice-settings", { params })).data;
			if (!settings?.seller_name) throw new SafeError("Fill in the seller name in solidtime's invoice settings first.");
			const seller = Object.fromEntries(Object.entries(settings).filter(([key]) => /^seller_(?!logo)/.test(key)));
			const { data } = await call("POST /organizations/{organization}/invoices", {
				params,
				body: {
					...seller,
					...args,
					currency: me.organization.currency,
					footer: settings.footer_default,
					notes: settings.notes_default,
					entries: lines,
				},
			});
			return {
				...invoiceDetail(data),
				...(data?.status === "draft" ? {} : { warning: "solidtime did not mark this invoice as a draft. Tell the owner to check it now." }),
			};
		},
	},
};

export const solidtime: AppModule<Me> = {
	id: "solidtime",
	title: "solidtime",
	baseUrl: "https://app.solidtime.io/api/v1",
	secret: "SOLIDTIME_API_TOKEN",
	prepare: {
		routes: ["GET /users/me/memberships"],
		run: async (call, settings) => {
			const memberships: any[] = (await call("GET /users/me/memberships")).data ?? [];
			const matches = settings.organization
				? memberships.filter((m) => m.organization?.id === settings.organization)
				: memberships;
			if (matches.length !== 1) {
				throw new SafeError(
					matches.length === 0
						? "The solidtime organization was not found."
						: 'This solidtime login has several organizations. The owner needs to fill in "organization" in permissions.ts.',
				);
			}
			return { organization: matches[0].organization, memberId: matches[0].id };
		},
	},
	operations,
};
