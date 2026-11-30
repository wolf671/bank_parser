"use client";

import {
	Alert,
	Box,
	Button,
	Chip,
	Container,
	CssBaseline,
	Dialog,
	DialogActions,
	DialogContent,
	DialogTitle,
	IconButton,
	LinearProgress,
	List,
	ListItem,
	ListItemButton,
	ListItemText,
	Paper,
	Stack,
	Step,
	StepLabel,
	Stepper,
	Tab,
	Tabs,
	Typography,
} from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EditableResult } from "@/lib/extract/resultSchema.ts";
import type { ExtractionSpec } from "@/lib/extract/spec.ts";
import { HeaderForm, JsonEditor, RowsTable, useValidity } from "./editors.tsx";

type SentPayload = {
	embeddingInput: string;
	messages: { role: string; content: string }[] | null;
	/** masked correction requests sent after the first answer */
	reviews?: string[];
} | null;

type DocView = {
	documentId: string;
	fileName: string;
	pageCount: number;
	status: "extracted" | "saved";
	targetTable: string | null;
	source: "llm" | "template" | "cached";
	templateScore: number | null;
	spec: ExtractionSpec;
	result: EditableResult;
	sentPayload: SentPayload;
};

type DocListItem = {
	id: string;
	fileName: string;
	status: string;
	targetTable: string | null;
	updatedAt: string;
};

const STEPS = [
	"Validating",
	"Reading",
	"Masking",
	"Matching template",
	"Asking AI",
	"AI review",
	"Extracting",
];

/** Why a step did not run, shown under it once processing has finished. */
const NOT_RUN: Record<string, string> = {
	"Asking AI": "template used",
	"AI review": "not needed",
};

const STEP_HINTS: Record<string, string> = {
	Validating: "Checking the file.",
	Reading:
		"Reading text. Scanned pages are OCR'd on this machine, about 4 seconds per page.",
	Masking: "Masking values before anything leaves the server.",
	"Matching template": "Looking for a known layout.",
	"Asking AI":
		"The AI is describing the layout from the masked skeleton. This usually takes 20-40 seconds.",
	"AI review":
		"The result had problems. The AI is correcting its layout from a masked problem report (no real values).",
	Extracting: "Applying the layout to the real text.",
};

export default function Home() {
	const [steps, setSteps] = useState<string[]>([]);
	const [stepDetail, setStepDetail] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [doc, setDoc] = useState<DocView | null>(null);
	// bumps on every load so reopening a document resets its editor state
	const [loadId, setLoadId] = useState(0);
	const [docs, setDocs] = useState<DocListItem[]>([]);
	const [docsError, setDocsError] = useState<string | null>(null);
	const [dragOver, setDragOver] = useState(false);
	const [busyFile, setBusyFile] = useState<string | null>(null);
	const [elapsed, setElapsed] = useState(0);
	useEffect(() => {
		if (!busy) return;
		const t0 = Date.now();
		setElapsed(0);
		const id = setInterval(
			() => setElapsed(Math.floor((Date.now() - t0) / 1000)),
			1000,
		);
		return () => clearInterval(id);
	}, [busy]);
	const inputRef = useRef<HTMLInputElement>(null);

	const refreshDocs = useCallback(async () => {
		try {
			const r = await fetch("/api/documents", { cache: "no-store" });
			const j = await r.json().catch(() => null);
			if (r.ok && j?.documents) {
				setDocs(j.documents);
				setDocsError(null);
			} else setDocsError(j?.error ?? `Could not load documents (${r.status})`);
		} catch {
			setDocsError("Could not reach the server");
		}
	}, []);
	useEffect(() => {
		refreshDocs();
	}, [refreshDocs]);

	const open = (d: DocView) => {
		setDoc(d);
		setLoadId((n) => n + 1);
	};

	const upload = async (file: File) => {
		setBusy(true);
		setBusyFile(file.name);
		setError(null);
		setSteps([]);
		setStepDetail(null);
		setDoc(null);
		try {
			const fd = new FormData();
			fd.append("file", file);
			const res = await fetch("/api/extract", { method: "POST", body: fd });
			if (!res.ok || !res.body) {
				const j = await res.json().catch(() => null);
				setError(j?.error ?? `Upload failed (${res.status})`);
				return;
			}
			const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
			let buf = "";
			let finished = false;
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buf += value;
				for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
					const ev = JSON.parse(buf.slice(0, i));
					buf = buf.slice(i + 1);
					if (ev.type === "step") {
						setSteps((s) => (s.at(-1) === ev.step ? s : [...s, ev.step]));
						setStepDetail(ev.detail ?? null);
					} else if (ev.type === "error") {
						finished = true;
						setError(ev.error);
					} else if (ev.type === "result") {
						finished = true;
						// a stored result: no pipeline ran, so don't show a stepper full of "skipped"
						if (ev.data.source === "cached") setSteps([]);
						open(ev.data);
					}
				}
			}
			if (!finished)
				setError(
					"The server stopped without sending a result. Check the terminal running the server, then try again.",
				);
			refreshDocs();
		} catch {
			setError("Network error while uploading");
		} finally {
			setBusy(false);
			setBusyFile(null);
			if (inputRef.current) inputRef.current.value = "";
		}
	};

	const reopen = async (id: string) => {
		setError(null);
		setSteps([]);
		const r = await fetch(`/api/documents?id=${encodeURIComponent(id)}`, {
			cache: "no-store",
		});
		const j = await r.json().catch(() => null);
		if (r.ok && j) open(j);
		else setError(j?.error ?? "Could not open document");
	};

	const [toDelete, setToDelete] = useState<DocListItem | null>(null);
	const [deleting, setDeleting] = useState(false);
	const doDelete = async () => {
		if (!toDelete) return;
		setDeleting(true);
		try {
			const r = await fetch(
				`/api/documents?id=${encodeURIComponent(toDelete.id)}`,
				{ method: "DELETE" },
			);
			const j = await r.json().catch(() => null);
			if (!r.ok) setError(j?.error ?? `Delete failed (${r.status})`);
			else if (doc?.documentId === toDelete.id) {
				setDoc(null);
				setSteps([]);
			}
		} catch {
			setError("Network error while deleting");
		} finally {
			setDeleting(false);
			setToDelete(null);
			refreshDocs();
		}
	};
	const askDelete = (id: string) => {
		const d = docs.find((x) => x.id === id);
		if (d) setToDelete(d);
	};

	return (
		<>
			<CssBaseline />
			<Container maxWidth="xl" sx={{ py: 3 }}>
				<Typography variant="h5" component="h1" gutterBottom>
					PDF statement extractor
				</Typography>
				<Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
					The AI only ever sees a masked skeleton of your document. Values are
					extracted on this server.
				</Typography>

				<Stack
					direction={{ xs: "column", md: "row" }}
					spacing={3}
					sx={{ alignItems: "flex-start" }}
				>
					<Box sx={{ flex: 1, minWidth: 0, width: "100%" }}>
						<Paper
							variant="outlined"
							component="label"
							onDragOver={(e) => {
								e.preventDefault();
								setDragOver(true);
							}}
							onDragLeave={() => setDragOver(false)}
							onDrop={(e) => {
								e.preventDefault();
								setDragOver(false);
								const f = e.dataTransfer.files[0];
								if (f && !busy) upload(f);
							}}
							sx={{
								display: "block",
								p: 4,
								textAlign: "center",
								borderStyle: "dashed",
								borderWidth: 2,
								cursor: busy ? "wait" : "pointer",
								bgcolor: dragOver ? "action.hover" : undefined,
							}}
						>
							<Typography>
								{busy
									? `Processing ${busyFile ?? "file"}... please keep this tab open`
									: "Drop a PDF statement here, or click to choose one"}
							</Typography>
							<input
								ref={inputRef}
								type="file"
								accept="application/pdf"
								hidden
								disabled={busy}
								onChange={(e) => {
									const f = e.target.files?.[0];
									if (f) upload(f);
								}}
							/>
						</Paper>

						{busy && (
							<Paper
								variant="outlined"
								sx={{ mt: 2, p: 2 }}
								role="status"
								aria-live="polite"
							>
								<Stack
									direction="row"
									spacing={1}
									sx={{ justifyContent: "space-between", mb: 1 }}
								>
									<Typography variant="body2">
										{steps.length === 0
											? "Uploading..."
											: `${steps.at(-1)}${stepDetail ? `: ${stepDetail}` : ""}...`}
									</Typography>
									<Typography variant="body2" color="text.secondary">
										{elapsed}s
									</Typography>
								</Stack>
								<LinearProgress />
								<Typography
									variant="caption"
									color="text.secondary"
									sx={{ display: "block", mt: 1 }}
								>
									{STEP_HINTS[steps.at(-1) ?? ""] ?? "Starting..."}
								</Typography>
							</Paper>
						)}

						{steps.length > 0 && (
							<Stepper sx={{ mt: 2 }} alternativeLabel>
								{STEPS.map((s) => {
									const seen = steps.includes(s);
									const finished = !busy && !error;
									return (
										<Step
											key={s}
											completed={seen && (finished || steps.at(-1) !== s)}
											active={busy && steps.at(-1) === s}
										>
											<StepLabel
												error={!!error && steps.at(-1) === s}
												optional={
													finished && !seen ? (
														<Typography variant="caption">
															{NOT_RUN[s] ?? "skipped"}
														</Typography>
													) : busy && steps.at(-1) === s && stepDetail ? (
														<Typography variant="caption">
															{stepDetail}
														</Typography>
													) : undefined
												}
											>
												{s}
											</StepLabel>
										</Step>
									);
								})}
							</Stepper>
						)}

						{error && (
							<Alert severity="error" sx={{ mt: 2 }}>
								{error}
							</Alert>
						)}

						{doc && (
							<DocumentView
								key={`${doc.documentId}-${loadId}`}
								doc={doc}
								onSaved={(d) => {
									setDoc(d);
									refreshDocs();
								}}
								onDelete={() => askDelete(doc.documentId)}
							/>
						)}
					</Box>

					<Paper
						variant="outlined"
						sx={{ width: { xs: "100%", md: 300 }, flexShrink: 0 }}
					>
						<Typography variant="subtitle1" sx={{ px: 2, pt: 1.5 }}>
							Documents
						</Typography>
						{docsError ? (
							<Alert
								severity="error"
								sx={{ m: 1 }}
								action={
									<Button size="small" onClick={refreshDocs}>
										Retry
									</Button>
								}
							>
								{docsError}
							</Alert>
						) : docs.length === 0 ? (
							<Typography
								variant="body2"
								color="text.secondary"
								sx={{ px: 2, pb: 2 }}
							>
								None yet
							</Typography>
						) : (
							<List dense>
								{docs.map((d) => (
									<ListItem
										key={d.id}
										disablePadding
										secondaryAction={
											<IconButton
												edge="end"
												size="small"
												aria-label={`Delete ${d.fileName}`}
												title="Delete"
												onClick={() => setToDelete(d)}
											>
												🗑
											</IconButton>
										}
									>
										<ListItemButton
											selected={doc?.documentId === d.id}
											onClick={() => reopen(d.id)}
										>
											<ListItemText
												primary={d.fileName}
												secondary={`${d.status}${d.targetTable ? ` → ${d.targetTable}` : ""} · ${new Date(d.updatedAt).toLocaleString()}`}
											/>
										</ListItemButton>
									</ListItem>
								))}
							</List>
						)}
					</Paper>
				</Stack>
			</Container>

			<Dialog open={!!toDelete} onClose={() => !deleting && setToDelete(null)}>
				<DialogTitle>Delete {toDelete?.fileName}?</DialogTitle>
				<DialogContent>
					<Typography variant="body2">
						This permanently removes the document and its extracted result
						{toDelete?.targetTable
							? `, and its saved rows in ${toDelete.targetTable}`
							: ""}
						. It cannot be undone. You can upload the PDF again afterwards to
						process it from scratch.
					</Typography>
				</DialogContent>
				<DialogActions>
					<Button onClick={() => setToDelete(null)} disabled={deleting}>
						Cancel
					</Button>
					<Button
						color="error"
						variant="contained"
						onClick={doDelete}
						disabled={deleting}
					>
						{deleting ? "Deleting..." : "Delete"}
					</Button>
				</DialogActions>
			</Dialog>
		</>
	);
}

function DocumentView({
	doc,
	onSaved,
	onDelete,
}: {
	doc: DocView;
	onSaved: (d: DocView) => void;
	onDelete: () => void;
}) {
	// the ONE state source for JSON, form and table
	// fixed key order (jsonb stores keys sorted, which would put rows before header)
	const [result, setResult] = useState<EditableResult>(() => ({
		header: doc.result.header,
		rows: doc.result.rows,
		warnings: doc.result.warnings,
	}));
	const [tab, setTab] = useState(0);
	const [populated, setPopulated] = useState(false);
	const [saving, setSaving] = useState(false);
	const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(
		null,
	);
	const [confirm, setConfirm] = useState<{ table: string; ddl: string } | null>(
		null,
	);
	const issues = useValidity(doc.spec, result);

	const save = async (confirmed: boolean) => {
		setSaving(true);
		setSaveMsg(null);
		try {
			const res = await fetch("/api/save", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					documentId: doc.documentId,
					result,
					confirm: confirmed,
				}),
			});
			const j = await res.json().catch(() => null);
			if (res.ok && j?.needsConfirm) setConfirm({ table: j.table, ddl: j.ddl });
			else if (res.ok && typeof j?.saved === "number") {
				setConfirm(null);
				setSaveMsg({
					ok: true,
					text: `Saved ${j.saved} row(s) to ${j.table}${j.created ? " (new table)" : ""}`,
				});
				onSaved({ ...doc, status: "saved", targetTable: j.table, result });
			} else {
				const detail = Array.isArray(j?.issues)
					? `: ${j.issues.slice(0, 3).join("; ")}`
					: "";
				setSaveMsg({
					ok: false,
					text: `${j?.error ?? `Save failed (${res.status})`}${detail}`,
				});
			}
		} catch {
			setSaveMsg({ ok: false, text: "Network error while saving" });
		} finally {
			setSaving(false);
		}
	};

	const sourceLabel =
		doc.source === "template"
			? `template match (${doc.templateScore?.toFixed(3)})`
			: doc.source === "cached"
				? "already processed"
				: "AI layout";

	return (
		<Paper variant="outlined" sx={{ mt: 2, p: 2 }}>
			<Stack
				direction="row"
				spacing={1}
				sx={{ alignItems: "center", flexWrap: "wrap", mb: 1 }}
			>
				<Typography variant="h6" component="h2" sx={{ mr: 1 }}>
					{doc.fileName}
				</Typography>
				<Chip size="small" label={`${doc.pageCount} page(s)`} />
				<Chip size="small" label={`${result.rows.length} row(s)`} />
				<Chip size="small" label={sourceLabel} />
				<Chip
					size="small"
					color={doc.status === "saved" ? "success" : "default"}
					label={doc.status}
				/>
				{doc.targetTable && (
					<Chip size="small" variant="outlined" label={doc.targetTable} />
				)}
				<Box sx={{ flex: 1 }} />
				<Button size="small" color="error" onClick={onDelete}>
					Delete
				</Button>
			</Stack>
			{doc.source === "cached" && (
				<Alert severity="info" sx={{ mb: 1 }}>
					This is the stored result for this file; it was not processed again.
					To re-process it with the current pipeline, delete it and upload the
					PDF again.
				</Alert>
			)}

			<Tabs
				value={tab}
				onChange={(_, v) => setTab(v)}
				sx={{ borderBottom: 1, borderColor: "divider", mb: 2 }}
			>
				<Tab label="JSON" />
				<Tab label="What the AI saw" />
				<Tab label="Spec" />
			</Tabs>

			{tab === 0 && (
				<JsonEditor spec={doc.spec} result={result} setResult={setResult} />
			)}
			{tab === 1 && <AiSaw payload={doc.sentPayload} source={doc.source} />}
			{tab === 2 && <Pre text={JSON.stringify(doc.spec, null, 2)} />}

			<Stack direction="row" spacing={1} sx={{ mt: 2, alignItems: "center" }}>
				<Button
					variant="contained"
					onClick={() => setPopulated(true)}
					disabled={populated}
				>
					Populate form
				</Button>
				<Button
					variant="contained"
					color="success"
					disabled={saving || issues.length > 0}
					onClick={() => save(false)}
				>
					{saving ? "Saving..." : "Save to DB"}
				</Button>
				{issues.length > 0 && (
					<Typography variant="body2" color="warning.main">
						Fix {issues.length} value problem(s) before saving
					</Typography>
				)}
			</Stack>
			{saveMsg && (
				<Alert severity={saveMsg.ok ? "success" : "error"} sx={{ mt: 2 }}>
					{saveMsg.text}
				</Alert>
			)}

			{populated && (
				<Stack spacing={2} sx={{ mt: 3 }}>
					{result.warnings.map((w) => (
						<Alert key={w} severity="warning">
							{w}
						</Alert>
					))}
					<Typography variant="subtitle1" component="h3">
						Header fields
					</Typography>
					<HeaderForm spec={doc.spec} result={result} setResult={setResult} />
					<Typography variant="subtitle1" component="h3">
						Rows
					</Typography>
					<RowsTable spec={doc.spec} result={result} setResult={setResult} />
				</Stack>
			)}

			<Dialog
				open={!!confirm}
				onClose={() => setConfirm(null)}
				maxWidth="md"
				fullWidth
			>
				<DialogTitle>Create table {confirm?.table}?</DialogTitle>
				<DialogContent>
					<Typography variant="body2" sx={{ mb: 1 }}>
						This table does not exist yet. The server will run exactly this SQL,
						then insert {result.rows.length} row(s):
					</Typography>
					<Pre text={confirm?.ddl ?? ""} />
				</DialogContent>
				<DialogActions>
					<Button onClick={() => setConfirm(null)}>Cancel</Button>
					<Button
						variant="contained"
						disabled={saving}
						onClick={() => save(true)}
					>
						Confirm
					</Button>
				</DialogActions>
			</Dialog>
		</Paper>
	);
}

function AiSaw({
	payload,
	source,
}: {
	payload: SentPayload;
	source: DocView["source"];
}) {
	if (!payload)
		return <Typography color="text.secondary">Nothing recorded.</Typography>;
	return (
		<Stack spacing={2}>
			<Typography variant="body2" color="text.secondary">
				This is everything about the document that left the server. Digits are
				9, letters A/a; only label words are kept.
			</Typography>
			{payload.messages ? (
				payload.messages.map((m) => (
					<Box key={m.role}>
						<Typography variant="subtitle2">Chat message ({m.role})</Typography>
						<Pre text={m.content} />
					</Box>
				))
			) : (
				<Alert severity="info">
					The AI chat model was not called
					{source === "template"
						? ": a stored template matched and applied without problems"
						: ""}
					.
				</Alert>
			)}
			{payload.reviews?.map((r, i) => (
				<Box key={r}>
					<Typography variant="subtitle2">
						AI review round {i + 1} (masked problem report sent back to the AI)
					</Typography>
					<Pre text={r} />
				</Box>
			))}
			<Box>
				<Typography variant="subtitle2">
					Embedding input (template matching)
				</Typography>
				<Pre text={payload.embeddingInput} />
			</Box>
		</Stack>
	);
}

function Pre({ text }: { text: string }) {
	return (
		<Box
			component="pre"
			sx={{
				m: 0,
				p: 1.5,
				bgcolor: "action.hover",
				borderRadius: 1,
				fontSize: 12,
				overflow: "auto",
				maxHeight: 480,
				whiteSpace: "pre",
			}}
		>
			{text}
		</Box>
	);
}
