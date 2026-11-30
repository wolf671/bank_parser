"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
	Alert,
	Box,
	Button,
	IconButton,
	Stack,
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableRow,
	TextField,
	Typography,
} from "@mui/material";
import {
	createColumnHelper,
	tableFeatures,
	useTable,
} from "@tanstack/react-table";
import {
	type Dispatch,
	type SetStateAction,
	useEffect,
	useMemo,
	useState,
} from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import {
	type EditableResult,
	resultSchemaFor,
	valueSchema,
} from "@/lib/extract/resultSchema.ts";
import type { ExtractionSpec } from "@/lib/extract/spec.ts";

export type Row = Record<string, string | null>;
type SetResult = Dispatch<SetStateAction<EditableResult>>;

const pretty = (v: unknown) => JSON.stringify(v, null, 2);
// Minimal shape needed to show JSON edits in the form/table. Full type checks are the indicator's job.
const LooseResult = z.object({
	header: z.record(z.string(), z.any()),
	rows: z.array(z.record(z.string(), z.any())),
	warnings: z.array(z.string()),
});

/** Validation summary for the shared state, used by the indicator and the Save button. */
export function useValidity(spec: ExtractionSpec, result: EditableResult) {
	const schema = useMemo(() => resultSchemaFor(spec), [spec]);
	return useMemo(() => {
		const r = schema.safeParse(result);
		return r.success
			? []
			: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
	}, [schema, result]);
}

export function JsonEditor({
	spec,
	result,
	setResult,
}: {
	spec: ExtractionSpec;
	result: EditableResult;
	setResult: SetResult;
}) {
	const [text, setText] = useState(() => pretty(result));
	const [parseError, setParseError] = useState<string | null>(null);
	const issues = useValidity(spec, result);

	// Edits from the form/table flow in here, unless the text already says the same thing.
	useEffect(() => {
		setText((t) => {
			try {
				if (JSON.stringify(JSON.parse(t)) === JSON.stringify(result)) return t;
			} catch {}
			return pretty(result);
		});
	}, [result]);

	const onText = (t: string) => {
		setText(t);
		let parsed: unknown;
		try {
			parsed = JSON.parse(t);
		} catch (e) {
			setParseError(`Invalid JSON: ${(e as Error).message}`);
			return;
		}
		const shape = LooseResult.safeParse(parsed);
		if (!shape.success) {
			setParseError(
				"JSON must be { header: {...}, rows: [...], warnings: [...] }",
			);
			return;
		}
		setParseError(null);
		// keep the user's object as typed: zod's copy reorders keys, which would reset the text and the cursor
		setResult(parsed as EditableResult);
	};

	return (
		<Stack spacing={1}>
			{parseError ? (
				<Alert severity="error">{parseError}</Alert>
			) : issues.length ? (
				<Alert severity="warning">
					{issues.length} value problem(s): {issues.slice(0, 3).join("; ")}
					{issues.length > 3 ? " ..." : ""}
				</Alert>
			) : (
				<Alert severity="success">Valid for this spec</Alert>
			)}
			<TextField
				multiline
				minRows={16}
				maxRows={40}
				value={text}
				onChange={(e) => onText(e.target.value)}
				slotProps={{
					input: { sx: { fontFamily: "monospace", fontSize: 13 } },
					htmlInput: { spellCheck: false },
				}}
				aria-label="Result JSON"
			/>
		</Stack>
	);
}

export function HeaderForm({
	spec,
	result,
	setResult,
}: {
	spec: ExtractionSpec;
	result: EditableResult;
	setResult: SetResult;
}) {
	const schema = useMemo(
		() =>
			z.object(
				Object.fromEntries(
					spec.headerFields.map((f) => [
						f.key,
						z
							.string()
							.transform((v) => (v === "" ? null : v))
							.pipe(valueSchema[f.type].nullable()),
					]),
				),
			),
		[spec],
	);
	const values = useMemo(
		() =>
			Object.fromEntries(
				spec.headerFields.map((f) => [
					f.key,
					String(result.header[f.key] ?? ""),
				]),
			),
		[spec, result.header],
	);
	const { control, formState, trigger } = useForm<Record<string, string>>({
		values,
		resolver: zodResolver(schema) as never,
		mode: "onChange",
	});
	// show errors for values that arrive from the JSON tab too
	useEffect(() => {
		if (values) trigger();
	}, [values, trigger]);

	return (
		<Box component="form" onSubmit={(e) => e.preventDefault()}>
			<Box
				sx={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
					gap: 2,
				}}
			>
				{spec.headerFields.map((f) => (
					<Controller
						key={f.key}
						name={f.key}
						control={control}
						render={({ field }) => (
							<TextField
								{...field}
								label={`${f.label} (${f.type})`}
								size="small"
								error={!!formState.errors[f.key]}
								helperText={
									formState.errors[f.key]?.message as string | undefined
								}
								onChange={(e) => {
									field.onChange(e);
									const v = e.target.value;
									setResult((r) => ({
										...r,
										header: { ...r.header, [f.key]: v === "" ? null : v },
									}));
								}}
							/>
						)}
					/>
				))}
			</Box>
		</Box>
	);
}

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Row>();
const PAGE = 100;

function cellError(
	type: keyof typeof valueSchema,
	v: string | null,
): string | null {
	const r = valueSchema[type].nullable().safeParse(v);
	return r.success ? null : (r.error.issues[0]?.message ?? "invalid");
}

export function RowsTable({
	spec,
	result,
	setResult,
}: {
	spec: ExtractionSpec;
	result: EditableResult;
	setResult: SetResult;
}) {
	const [page, setPage] = useState(0);
	const columns = useMemo(
		() =>
			helper.columns([
				...spec.table.columns.map((c) =>
					helper.display({
						id: c.key,
						header: `${c.label} (${c.type})`,
						cell: ({ row }) => {
							const v = (row.original[c.key] ?? null) as string | null;
							const err = cellError(c.type, v);
							return (
								<TextField
									variant="standard"
									size="small"
									fullWidth
									value={v ?? ""}
									error={!!err}
									title={err ?? ""}
									slotProps={{
										htmlInput: {
											"aria-label": `Row ${row.index + 1} ${c.label}`,
										},
									}}
									onChange={(e) => {
										const nv = e.target.value === "" ? null : e.target.value;
										setResult((r) => ({
											...r,
											rows: r.rows.map((x, i) =>
												i === row.index ? { ...x, [c.key]: nv } : x,
											),
										}));
									}}
								/>
							);
						},
					}),
				),
				helper.display({
					id: "_actions",
					header: "",
					cell: ({ row }) => (
						<IconButton
							size="small"
							aria-label={`Delete row ${row.index + 1}`}
							onClick={() =>
								setResult((r) => ({
									...r,
									rows: r.rows.filter((_, i) => i !== row.index),
								}))
							}
						>
							✕
						</IconButton>
					),
				}),
			]),
		[spec, setResult],
	);
	const table = useTable({ features, columns, data: result.rows as Row[] });
	const rows = table.getRowModel().rows;
	const pages = Math.max(1, Math.ceil(rows.length / PAGE));
	const current = Math.min(page, pages - 1);

	const addRow = () => {
		const empty = Object.fromEntries(
			spec.table.columns.map((c) => [c.key, null]),
		);
		setResult((r) => ({ ...r, rows: [...r.rows, empty] }));
		setPage(Math.floor(rows.length / PAGE));
	};

	return (
		<Stack spacing={1}>
			<Box sx={{ overflowX: "auto" }}>
				<Table size="small" stickyHeader>
					<TableHead>
						{table.getHeaderGroups().map((g) => (
							<TableRow key={g.id}>
								<TableCell>#</TableCell>
								{g.headers.map((h) => (
									<TableCell
										key={h.id}
										sx={{ whiteSpace: "nowrap", fontWeight: 600 }}
									>
										<table.FlexRender header={h} />
									</TableCell>
								))}
							</TableRow>
						))}
					</TableHead>
					<TableBody>
						{rows.slice(current * PAGE, (current + 1) * PAGE).map((row) => (
							<TableRow key={row.id}>
								<TableCell sx={{ color: "text.secondary" }}>
									{row.index + 1}
								</TableCell>
								{row.getAllCells().map((cell) => (
									<TableCell
										key={cell.id}
										sx={{ minWidth: cell.column.id === "_actions" ? 40 : 120 }}
									>
										<table.FlexRender cell={cell} />
									</TableCell>
								))}
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Box>
			<Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
				<Button size="small" variant="outlined" onClick={addRow}>
					Add row
				</Button>
				<Box sx={{ flex: 1 }} />
				{pages > 1 && (
					<>
						<Button
							size="small"
							disabled={current === 0}
							onClick={() => setPage(current - 1)}
						>
							Prev
						</Button>
						<Typography variant="body2">
							Page {current + 1} of {pages} ({rows.length} rows)
						</Typography>
						<Button
							size="small"
							disabled={current >= pages - 1}
							onClick={() => setPage(current + 1)}
						>
							Next
						</Button>
					</>
				)}
			</Stack>
		</Stack>
	);
}
