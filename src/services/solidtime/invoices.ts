/**
 * Invoices, and the clients' details on them.
 *
 * This part of solidtime isn't in its public server code. The addresses and fields come from
 * solidtime's own published API client.
 */
import { z } from "zod";
import { SafeError } from "../../shared/errors";
import { day, id, inOrganization, many, one, type Operations, page, pick, simple } from "./shared";

const INVOICE = ["id", "reference", "recipient", "invoice_recipient_id", "status", "date", "due_at", "paid_date"];
const INVOICE_DETAIL = [
	"id", "reference", "status", "currency", "date", "due_at", "paid_date", "billing_period_start",
	"billing_period_end", "invoice_recipient_id", "tax_rate", "discount_type", "discount_amount",
];
const INVOICE_LINE = ["name", "description", "unit_price", "quantity"];
/** Without addresses, tax numbers, bank details or notes. */
const plain = (invoice: any) => ({
	...pick(invoice, INVOICE_DETAIL),
	recipient: invoice?.recipient?.name,
	lines: (invoice?.entries ?? []).map((line: any) => pick(line, INVOICE_LINE)),
});
const showPlain = (answer: any) => plain(answer?.data);

const text = z.string().max(500).nullable().optional();
const long = z.string().max(5000).nullable().optional();
const address = (start: string) => Object.fromEntries(["line_1", "line_2", "line_3", "post_code", "city", "country"].map((part) => [`${start}address_${part}`, text]));
const seller = { seller_name: z.string().min(1).max(255).optional(), seller_vatin: text, ...address("seller_"), seller_phone: text, seller_email: text };
const recipient = { vatin: text, ...address(""), phone: text, email: text, is_archived: z.boolean().optional() };
const RECIPIENT = ["id", "name", ...Object.keys(recipient), "invoices_count", "has_non_draft_invoices"];
const SETTINGS = [...Object.keys(seller), "footer_default", "notes_default", "tax_rate_default", "e_invoicing_enabled"];
const line = z.object({
	name: z.string().min(1).max(255),
	description: z.string().max(5000).optional(),
	unit_price: z.number().int().min(0).describe("Cents"),
	quantity: z.number().min(0).max(100_000),
});
const file = (answer: any) => pick(answer, ["download_link"]);

const INVOICES = "/organizations/{organization}/invoices";
const RECIPIENTS = "/organizations/{organization}/invoice-recipients";

export const invoices: Operations = {
	list_invoices: simple({
		level: "read",
		title: "List invoices",
		description: "Invoice references, recipients, dates and status.",
		input: z.object({ page, status: z.enum(["draft", "sent", "paid", "cancelled"]).optional() }),
		route: `GET ${INVOICES}`,
		show: many(INVOICE),
	}),
	get_invoice: simple({
		level: "read",
		title: "Get one invoice",
		description: "One invoice's dates, status and lines. unit_price is in cents. Addresses, tax numbers, bank details and notes are left out.",
		input: z.object({ invoice_id: id }),
		route: `GET ${INVOICES}/{invoice}`,
		show: showPlain,
	}),
	get_full_invoice: simple({
		level: "read",
		marks: ["PRIVATE"],
		title: "Get one invoice with every detail",
		description: "Everything on one invoice, with addresses, tax numbers, bank details and notes. Amounts are in cents.",
		input: z.object({ invoice_id: id }),
		route: `GET ${INVOICES}/{invoice}`,
		show: (answer) => answer.data,
	}),
	list_invoice_recipients: simple({
		level: "read",
		marks: ["PRIVATE"],
		title: "List invoice recipients",
		description: "Who invoices are addressed to, with their address, tax number, phone and email.",
		route: `GET ${RECIPIENTS}`,
		show: many(RECIPIENT),
	}),
	get_invoice_recipient: simple({
		level: "read",
		marks: ["PRIVATE"],
		title: "Get one invoice recipient",
		description: "One recipient's address, tax number, phone and email.",
		input: z.object({ invoice_recipient_id: id }),
		route: `GET ${RECIPIENTS}/{invoice_recipient}`,
		show: one(RECIPIENT),
	}),
	get_invoice_settings: simple({
		level: "read",
		marks: ["PRIVATE"],
		title: "Get invoice settings",
		description: "The seller details, footer, notes and tax rate that new invoices start with.",
		route: "GET /organizations/{organization}/invoice-settings",
		show: one(SETTINGS),
	}),

	create_draft_invoice: {
		level: "write",
		marks: ["MONEY"],
		title: "Make a draft invoice",
		description: "Makes one draft invoice for the owner to check and send in solidtime. It can't send, change or delete an invoice, and calling it twice makes two. Look at list_invoices first for the next reference. Seller details come from the owner's solidtime invoice settings. It sets no tax, discount or bank details: say so to the owner. unit_price is in cents.",
		input: z.object({
			invoice_recipient_id: id.describe("From list_invoices, on an earlier invoice to the same client"),
			reference: z.string().min(1).max(100),
			date: day,
			due_at: day.optional(),
			billing_period_start: day.optional(),
			billing_period_end: day.optional(),
			lines: z.array(line).min(1).max(100),
		}),
		routes: ["GET /organizations/{organization}/invoice-settings", `POST ${INVOICES}`],
		run: async ({ lines, ...args }, call, me) => {
			const ask = inOrganization(call, me);
			const settings = (await ask("GET /organizations/{organization}/invoice-settings")).data;
			if (!settings?.seller_name) throw new SafeError("Fill in the seller name in solidtime's invoice settings first.");
			const { data } = await ask(`POST ${INVOICES}`, {
				body: {
					...pick(settings, Object.keys(seller)),
					...args,
					currency: me.organization.currency,
					footer: settings.footer_default,
					notes: settings.notes_default,
					entries: lines,
				},
			});
			return {
				...plain(data),
				...(data?.status === "draft" ? {} : { warning: "solidtime did not mark this invoice as a draft. Tell the owner to check it now." }),
			};
		},
	},
	copy_invoice: simple({
		level: "write",
		marks: ["MONEY"],
		title: "Copy an invoice",
		description: "Makes a new invoice from an earlier one, under a new reference. Check its dates and status.",
		input: z.object({ invoice_id: id, reference: z.string().min(1).max(100) }),
		route: `POST ${INVOICES}/{invoice}/copy`,
		show: showPlain,
	}),
	update_invoice: {
		level: "write",
		marks: ["MONEY"],
		title: "Change an invoice",
		description: "Changes an invoice's recipient, dates, lines, tax, discount or notes, also when it isn't a draft any more. Not its status, seller or bank details. Give only what should change. lines replaces all lines.",
		input: z.object({
			invoice_id: id,
			invoice_recipient_id: id.optional(),
			reference: z.string().min(1).max(100).optional(),
			date: day.optional(),
			due_at: day.nullable().optional(),
			billing_period_start: day.nullable().optional(),
			billing_period_end: day.nullable().optional(),
			tax_rate: z.number().int().min(0).optional().describe("In the form get_invoice shows"),
			discount_type: z.enum(["percentage", "fixed"]).optional(),
			discount_amount: z.number().int().min(0).optional().describe("In the form get_invoice shows"),
			footer: long,
			notes: long,
			payment_terms: long,
			lines: z.array(line).min(1).max(100).optional(),
		}),
		routes: [`PUT ${INVOICES}/{invoice}`],
		run: async ({ invoice_id, lines, ...body }, call, me) =>
			showPlain(
				await inOrganization(call, me)(`PUT ${INVOICES}/{invoice}`, {
					params: { invoice: invoice_id },
					body: { ...body, ...(lines ? { entries: lines } : {}) },
				}),
			),
	},
	set_invoice_status: simple({
		level: "write",
		marks: ["MONEY"],
		title: "Set an invoice's status",
		description: "Marks an invoice as a draft, sent, paid or cancelled.",
		input: z.object({ invoice_id: id, status: z.enum(["draft", "sent", "paid", "cancelled"]), paid_date: day.optional() }),
		route: `PUT ${INVOICES}/{invoice}`,
		show: showPlain,
	}),
	create_invoice_recipient: simple({
		level: "write",
		marks: ["PRIVATE"],
		title: "Add an invoice recipient",
		description: "Adds someone that invoices can be addressed to.",
		input: z.object({ name: z.string().min(1).max(255), ...recipient }),
		route: `POST ${RECIPIENTS}`,
		show: one(RECIPIENT),
	}),
	update_invoice_recipient: simple({
		level: "write",
		marks: ["PRIVATE"],
		title: "Change an invoice recipient",
		description: "Changes a recipient's details. Give all of them, also those that stay the same.",
		input: z.object({ invoice_recipient_id: id, name: z.string().min(1).max(255), ...recipient }),
		route: `PUT ${RECIPIENTS}/{invoice_recipient}`,
		show: one(RECIPIENT),
	}),
	copy_invoice_recipient: simple({
		level: "write",
		marks: ["PRIVATE"],
		title: "Copy an invoice recipient",
		description: "Makes a new recipient from an earlier one, with the details given.",
		input: z.object({ invoice_recipient_id: id, name: z.string().min(1).max(255), ...recipient }),
		route: `POST ${RECIPIENTS}/{invoice_recipient}/duplicate`,
		show: one(RECIPIENT),
	}),

	delete_invoice: simple({
		level: "delete",
		marks: ["MONEY"],
		title: "Delete an invoice",
		description: "Deletes an invoice.",
		input: z.object({ invoice_id: id }),
		route: `DELETE ${INVOICES}/{invoice}`,
	}),
	delete_invoice_recipient: simple({
		level: "delete",
		title: "Delete an invoice recipient",
		description: "Deletes someone that invoices can be addressed to.",
		input: z.object({ invoice_recipient_id: id }),
		route: `DELETE ${RECIPIENTS}/{invoice_recipient}`,
	}),

	download_invoice: simple({
		level: "share",
		marks: ["PRIVATE"],
		title: "Get an invoice as a PDF",
		description: "Returns a download link for an invoice's PDF, with every detail on it. The link may work without signing in.",
		input: z.object({ invoice_id: id, with_e_invoice: z.boolean().default(false) }),
		route: `POST ${INVOICES}/{invoice}/download`,
		show: file,
	}),
	download_e_invoice: simple({
		level: "share",
		marks: ["PRIVATE"],
		title: "Get an invoice as an e-invoice file",
		description: "Returns a download link for an invoice's e-invoice file, with every detail in it. The link may work without signing in.",
		input: z.object({ invoice_id: id }),
		route: `POST ${INVOICES}/{invoice}/download-e-invoice`,
		show: file,
	}),

	change_invoice_seller: simple({
		level: "admin",
		marks: ["PRIVATE", "MONEY"],
		title: "Change the seller or bank account on an invoice",
		description: "Changes the seller's details on one invoice, or the bank account (IBAN) it asks to be paid into. Give only what should change.",
		input: z.object({ invoice_id: id, ...seller, payment_iban: text }),
		route: `PUT ${INVOICES}/{invoice}`,
		show: showPlain,
	}),
	update_invoice_settings: simple({
		level: "admin",
		marks: ["PRIVATE", "MONEY"],
		title: "Change invoice settings",
		description: "Changes the seller details, footer, notes and tax rate that new invoices start with. Give only what should change.",
		input: z.object({ ...seller, footer_default: long, notes_default: long, tax_rate_default: z.number().min(0).nullable().optional(), e_invoicing_enabled: z.boolean().optional() }),
		route: "PUT /organizations/{organization}/invoice-settings",
		show: one(SETTINGS),
	}),
};
