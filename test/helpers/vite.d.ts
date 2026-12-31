/** What the test runner (Vite) adds: a file as text, and all files that fit a pattern. */
declare module "*?raw" {
	const text: string;
	export default text;
}
interface ImportMeta {
	glob<T = unknown>(pattern: string, options?: { eager?: boolean; query?: string; import?: string }): Record<string, T>;
}
