import { describe, expect, it } from "vitest";
import { solidtime } from "../../src/services/solidtime";
import { API, ENTRY, internet, MEMBER, ORG, PERIOD, useFakeInternet } from "../helpers/internet";
import { allowing, allowingEverything, run } from "../helpers/permissions";

useFakeInternet();
const every = allowingEverything(solidtime);
const reading = allowing(solidtime, ...Object.keys(solidtime.operations).filter((name) => solidtime.operations[name]!.level === "read"));

describe("reading", () => {
	it("rejects IDs and dates that are not in the expected form", async () => {
		await expect(run(reading, "get_invoice", { invoice_id: "../../users/me/api-tokens" })).rejects.toThrow();
		await expect(run(reading, "list_time_entries", { start: "yesterday", end: "now" })).rejects.toThrow();
		expect(internet.calls).toHaveLength(0);
	});

	it("leaves private invoice details out", async () => {
		internet.answers[`GET ${API}/organizations/${ORG}/invoices/${ENTRY}`] = () =>
			Response.json({
				data: {
					id: ENTRY, reference: "INV-1", payment_iban: "SECRET-IBAN", seller_vatin: "SECRET-TAX", seller_address_line_1: "SECRET-STREET",
					notes: "SECRET-NOTE", recipient: { name: "Client", email: "SECRET-MAIL" }, entries: [{ name: "Work", unit_price: 100, quantity: 2 }],
				},
			});
		const text = JSON.stringify(await run(reading, "get_invoice", { invoice_id: ENTRY }));
		expect(text).toContain("INV-1");
		expect(text).not.toContain("SECRET");
	});

	it("says there is no timer when solidtime has none", async () => {
		internet.answers[`GET ${API}/users/me/time-entries/active`] = () => new Response("{}", { status: 404 });
		expect(await run(reading, "get_running_timer", {})).toEqual({ running: null });
	});

	it("stops when it can't tell which organization to use", async () => {
		const one = { id: MEMBER, organization: { id: ORG, name: "A", currency: "CAD" } };
		internet.answers[`GET ${API}/users/me/memberships`] = () => Response.json({ data: [one, one] });
		await expect(run(reading, "list_tags", {})).rejects.toThrow("several organizations");
	});
});

describe("changes, once switched on", () => {
	const TIME = `${API}/organizations/${ORG}/time-entries`;
	const WITHIN = { period_start: PERIOD.start, period_end: PERIOD.end };

	it("changes and deletes only the owner's own time, though solidtime would allow more", async () => {
		internet.answers[`GET ${TIME}`] = () => Response.json({ data: [{ id: ENTRY }] });
		internet.answers[`PUT ${TIME}/${ENTRY}`] = () => Response.json({ data: { id: ENTRY, description: "new", user_id: "hidden" } });
		internet.answers[`DELETE ${TIME}`] = () => Response.json({ success: [ENTRY], error: [] });
		expect(await run(every, "update_time_entry", { time_entry_id: ENTRY, ...WITHIN, description: "new" })).toEqual({ id: ENTRY, description: "new" });
		expect(JSON.parse(internet.calls.at(-1)!.body)).toEqual({ description: "new" });
		await run(every, "delete_time_entries", { time_entry_ids: [ENTRY], ...WITHIN });
		expect(internet.calls.at(-1)!.url.searchParams.getAll("ids[]")).toEqual([ENTRY]);
		const checks = internet.calls.filter((c) => c.method === "GET" && c.url.pathname.endsWith("/time-entries"));
		expect(checks.map((c) => c.url.searchParams.get("member_id"))).toEqual([MEMBER, MEMBER]);

		internet.calls = [];
		const other = { ...WITHIN, description: "x" };
		await expect(run(every, "update_time_entry", { time_entry_id: ORG, ...other })).rejects.toThrow("Nothing was changed");
		await expect(run(every, "update_time_entries", { time_entry_ids: [ENTRY, ORG], ...other })).rejects.toThrow("Nothing was changed");
		await expect(run(every, "delete_time_entries", { time_entry_ids: [ENTRY, ORG], ...WITHIN })).rejects.toThrow("Nothing was changed");
		expect(internet.calls.every((c) => c.method === "GET")).toBe(true);
	});

	it("keeps a project's client when something else changes", async () => {
		const project = `${API}/organizations/${ORG}/projects/${ENTRY}`;
		internet.answers[`GET ${project}`] = () => Response.json({ data: { id: ENTRY, name: "P", color: "#123456", is_billable: true, client_id: MEMBER, billable_rate: 100 } });
		internet.answers[`PUT ${project}`] = () => Response.json({ data: { id: ENTRY } });
		await run(every, "update_project", { project_id: ENTRY, name: "New" });
		expect(JSON.parse(internet.calls.at(-1)!.body)).toEqual({ name: "New", color: "#123456", is_billable: true, client_id: MEMBER });
	});

	it("shares a report only through its own switch", async () => {
		internet.answers[`POST ${API}/organizations/${ORG}/reports`] = () => Response.json({ data: { id: ENTRY, shareable_link: "SECRET-LINK" } });
		const report = { name: "R", ...PERIOD, group: "project", sub_group: "task", history_group: "day", is_public: true, member_ids: [ORG] };
		expect(JSON.stringify(await run(every, "create_report", report))).not.toContain("SECRET");
		expect(JSON.parse(internet.calls.at(-1)!.body)).toMatchObject({ is_public: false, properties: { member_ids: [MEMBER], group: "project" } });
	});

	it("copes with an empty answer", async () => {
		internet.answers[`DELETE ${API}/organizations/${ORG}/tags/${ENTRY}`] = () => new Response(null, { status: 204 });
		expect(await run(every, "delete_tag", { tag_id: ENTRY })).toEqual({ done: true });
	});

	it("adds a time entry only for the owner", async () => {
		internet.answers[`POST ${API}/organizations/${ORG}/time-entries`] = () => Response.json({ data: { id: ENTRY } });
		await run(allowing(solidtime, "create_time_entry"), "create_time_entry", { ...PERIOD, billable: true, member_id: "someone-else" });
		expect(JSON.parse(internet.calls.at(-1)!.body)).toEqual({ ...PERIOD, billable: true, member_id: MEMBER });
	});

	it("adds a past time entry with its project, task and description, and hides the rest", async () => {
		const entry = { start: "2020-01-31T22:00:00Z", end: "2020-01-31T22:30:00Z", project_id: ENTRY, task_id: ORG, description: "Example", billable: false };
		internet.answers[`POST ${API}/organizations/${ORG}/time-entries`] = () => Response.json({ data: { id: ENTRY, ...entry, user_id: "hidden" } }, { status: 201 });
		const adding = allowing(solidtime, "create_time_entry");
		expect(await run(adding, "create_time_entry", entry)).toEqual({ id: ENTRY, ...entry });
		expect(JSON.parse(internet.calls.at(-1)!.body)).toEqual({ ...entry, member_id: MEMBER });
		const sent = internet.calls.length;
		for (const wrong of [{ start: "yesterday" }, { end: undefined }, { billable: undefined }, { project_id: "Admin" }]) {
			await expect(run(adding, "create_time_entry", { ...entry, ...wrong })).rejects.toThrow();
		}
		expect(internet.calls).toHaveLength(sent);
	});

	it("makes an invoice from the saved seller details without showing them", async () => {
		internet.answers[`GET ${API}/organizations/${ORG}/invoice-settings`] = () =>
			Response.json({ data: { seller_name: "Me", seller_vatin: "SECRET-TAX", logo_url: "x", footer_default: "f", notes_default: null } });
		internet.answers[`POST ${API}/organizations/${ORG}/invoices`] = () =>
			Response.json({ data: { id: ENTRY, status: "draft", seller_vatin: "SECRET-TAX", recipient: { name: "Client" }, entries: [] } });
		const result = await run(
			allowing(solidtime, "create_draft_invoice"),
			"create_draft_invoice",
			{ invoice_recipient_id: ENTRY, reference: "INV-2", date: "2026-12-28", lines: [{ name: "Work", unit_price: 100, quantity: 1 }] },
		);
		expect(JSON.parse(internet.calls.at(-1)!.body)).toMatchObject({ seller_name: "Me", seller_vatin: "SECRET-TAX", currency: "CAD", reference: "INV-2" });
		expect(JSON.stringify(result)).not.toContain("SECRET");
		expect(result).toMatchObject({ status: "draft" });
		expect(result).not.toHaveProperty("warning");
		expect(internet.calls.map((c) => `${c.method} ${c.url.pathname.split("/").at(-1)}`)).toEqual(["GET memberships", "GET invoice-settings", "POST invoices"]);
	});

	it("warns when solidtime doesn't make the invoice a draft", async () => {
		internet.answers[`GET ${API}/organizations/${ORG}/invoice-settings`] = () => Response.json({ data: { seller_name: "Me" } });
		internet.answers[`POST ${API}/organizations/${ORG}/invoices`] = () => Response.json({ data: { id: ENTRY, status: "sent", entries: [] } });
		const invoice = { invoice_recipient_id: ENTRY, reference: "INV-3", date: "2026-12-28", lines: [{ name: "Work", unit_price: 100, quantity: 1 }] };
		expect(await run(allowing(solidtime, "create_draft_invoice"), "create_draft_invoice", invoice)).toHaveProperty("warning");
	});
});
