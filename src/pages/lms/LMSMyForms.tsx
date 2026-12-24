/**
 * LMS My Forms — the employee-facing counterpart to the Company Admin's
 * Forms page. Employees have no business with form *management* (that
 * page is now admin-only, see `App.tsx`'s `ADMIN_ROLES` gate), but they
 * still need a real desktop path to see what's assigned to them and
 * submit it — this page is that path. Fetches each assigned form by id
 * rather than the admin form-list endpoint, since that one 403s for a
 * non-admin token.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { ClipboardCheck, Clock, AlertTriangle, CheckCircle2, X, AlertCircle, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useLMS } from "./LMSContext";
import { LMSLayout } from "./LMSLayout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import {
  getFormAssignments, getFormById, getAnswerSets, submitFormResponse, ApiError,
  type FormAssignmentRecord, type FormRecord, type FormFieldRecord, type AnswerSetRecord,
  type FormResponseTableRow,
} from "@/lib/api";
import { formatDueDate } from "@/lib/dates";
import type { LogicRule } from "./formBuilder/types";
import { evaluateLogic, isAnswerEmpty, type FieldAnswer, type FieldAnswers } from "./formBuilder/logic";
import { PhotoField } from "./formBuilder/PhotoField";

const STATUS_BADGE: Record<string, string> = {
  assigned: "bg-gray-100 text-gray-600",
  overdue: "bg-red-100 text-red-700",
  submitted: "bg-green-100 text-green-700",
};

const STATUS_LABEL: Record<string, string> = {
  assigned: "Not Started",
  overdue: "Overdue",
  submitted: "Submitted",
};

function resolveOptions(field: FormFieldRecord, answerSets: AnswerSetRecord[]): string[] {
  if (field.answerSetId) return answerSets.find((a) => a._id === field.answerSetId)?.options ?? [];
  if (field.type === "yes_no") return ["Yes", "No"];
  if (field.type === "yes_no_na") return ["Yes", "No", "N/A"];
  return field.options ?? [];
}

interface AssignmentRow extends FormAssignmentRecord {
  formTitle: string;
}

// ─── Fill Form Modal ───────────────────────────────────────────────────────

function FillFormModal({ form, answerSets, onClose, onSubmitted }: {
  form: FormRecord;
  answerSets: AnswerSetRecord[];
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const { effectiveUser, effectiveCompanyId } = useLMS();
  const logic = (form.logic as LogicRule[] | undefined) ?? [];
  const pages = form.pages ?? [];
  const [pageIndex, setPageIndex] = useState(0);
  const [answers, setAnswers] = useState<FieldAnswers>({});
  const [tableRows, setTableRows] = useState<Record<string, { cells: Record<string, string> }[]>>({});
  const [missingRequired, setMissingRequired] = useState<Set<string>>(new Set());
  const [isSubmitting, setIsSubmitting] = useState(false);
  /** Photo fields currently uploading, so Next/Submit waits for them. */
  const [uploading, setUploading] = useState<Set<string>>(new Set());
  const setFieldUploading = useCallback((fieldId: string, busy: boolean) => {
    setUploading((prev) => {
      if (prev.has(fieldId) === busy) return prev;
      const next = new Set(prev);
      if (busy) next.add(fieldId); else next.delete(fieldId);
      return next;
    });
  }, []);

  const currentPage = pages[pageIndex];
  const { hidden, followups, skipTarget } = useMemo(() => evaluateLogic(logic, answers), [logic, answers]);
  /** Pages visited, so Previous retraces the path after a "skip to" rule. */
  const [history, setHistory] = useState<number[]>([]);

  const findMissingRequired = (page: typeof currentPage): string[] => {
    if (!page) return [];
    const missing: string[] = [];
    for (const item of page.items) {
      if (item.kind !== "section") continue;
      for (const field of item.fields) {
        if (hidden.has(field._id)) continue;
        if (!field.required) continue;
        if (isAnswerEmpty(answers[field._id])) missing.push(field._id);
      }
    }
    return missing;
  };

  const setAnswer = (fieldId: string, value: FieldAnswer) => {
    setAnswers((prev) => ({ ...prev, [fieldId]: value }));
    if (!isAnswerEmpty(value)) {
      setMissingRequired((prev) => {
        if (!prev.has(fieldId)) return prev;
        const next = new Set(prev);
        next.delete(fieldId);
        return next;
      });
    }
  };

  const addTableRow = (itemId: string, columnIds: string[]) => {
    setTableRows((prev) => ({
      ...prev,
      [itemId]: [...(prev[itemId] ?? []), { cells: Object.fromEntries(columnIds.map((c) => [c, ""])) }],
    }));
  };

  const removeTableRow = (itemId: string, rowIndex: number) => {
    setTableRows((prev) => ({ ...prev, [itemId]: (prev[itemId] ?? []).filter((_, i) => i !== rowIndex) }));
  };

  const setTableCell = (itemId: string, rowIndex: number, columnId: string, value: string) => {
    setTableRows((prev) => {
      const rows = [...(prev[itemId] ?? [])];
      rows[rowIndex] = { cells: { ...rows[rowIndex].cells, [columnId]: value } };
      return { ...prev, [itemId]: rows };
    });
  };

  const handleNext = () => {
    if (uploading.size > 0) {
      toast.error("Wait for the photo to finish uploading.");
      return;
    }
    const missing = findMissingRequired(currentPage);
    if (missing.length > 0) {
      setMissingRequired(new Set(missing));
      toast.error("Answer all required questions before continuing.");
      return;
    }
    setMissingRequired(new Set());
    const target = skipTarget ? pages.findIndex((p) => p._id === skipTarget) : -1;
    const next = target > pageIndex ? target : pageIndex + 1;
    if (next < pages.length) {
      setHistory((prev) => [...prev, pageIndex]);
      setPageIndex(next);
    } else handleSubmit();
  };

  const handleBack = () => {
    setPageIndex(history[history.length - 1] ?? 0);
    setHistory((prev) => prev.slice(0, -1));
  };

  const handleSubmit = async () => {
    if (!effectiveUser?.id || !effectiveCompanyId) return;
    setIsSubmitting(true);
    try {
      // an answer to a question the rules have since hidden is withdrawn
      const answerList = Object.entries(answers)
        .filter(([fieldId, value]) => !hidden.has(fieldId) && !isAnswerEmpty(value))
        .map(([fieldId, value]) => ({ fieldId, value }));
      const tableRowList: FormResponseTableRow[] = Object.entries(tableRows)
        .filter(([, rows]) => rows.length > 0)
        .map(([itemId, rows]) => ({
          itemId,
          rows: rows.map((r) => ({ cells: Object.entries(r.cells).map(([columnId, value]) => ({ columnId, value })) })),
        }));
      await submitFormResponse(form._id, {
        companyId: effectiveCompanyId,
        submittedBy: effectiveUser.id,
        answers: answerList,
        tableRows: tableRowList.length > 0 ? tableRowList : undefined,
      });
      toast.success("Form submitted.");
      onSubmitted();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Couldn't submit the form.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderField = (field: FormFieldRecord) => {
    if (hidden.has(field._id)) return null;
    const options = resolveOptions(field, answerSets);
    const isMissing = missingRequired.has(field._id);
    const stored = answers[field._id];
    const text = typeof stored === "string" ? stored : "";
    const ticked = Array.isArray(stored) ? stored : [];

    let control: React.ReactNode;
    switch (field.type) {
      case "long_text":
        control = <Textarea value={text} onChange={(e) => setAnswer(field._id, e.target.value)} rows={3} className="text-sm resize-none" />;
        break;
      case "number":
        control = <Input type="number" value={text} onChange={(e) => setAnswer(field._id, e.target.value)} className="text-sm" />;
        break;
      case "date":
        control = <Input type="date" value={text} onChange={(e) => setAnswer(field._id, e.target.value)} className="text-sm" />;
        break;
      case "datetime":
        control = <Input type="datetime-local" value={text} onChange={(e) => setAnswer(field._id, e.target.value)} className="text-sm" />;
        break;
      case "dropdown":
      case "multiple_choice":
      case "yes_no":
      case "yes_no_na":
        control = (
          <Select value={text} onValueChange={(v) => setAnswer(field._id, v)}>
            <SelectTrigger className="text-sm"><SelectValue placeholder="Select…" /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
          </Select>
        );
        break;
      case "checkbox":
        control = (
          <div className="space-y-1.5">
            {options.map((o) => (
              <label key={o} className="flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" className="accent-[#0047AB]" checked={ticked.includes(o)} onChange={(e) => setAnswer(field._id, e.target.checked ? [...ticked, o] : ticked.filter((v) => v !== o))} />
                {o}
              </label>
            ))}
          </div>
        );
        break;
      case "photo":
        control = (
          <PhotoField
            value={text}
            onChange={(v) => setAnswer(field._id, v)}
            onBusyChange={(busy) => setFieldUploading(field._id, busy)}
            invalid={isMissing}
          />
        );
        break;
      default:
        control = <Input value={text} onChange={(e) => setAnswer(field._id, e.target.value)} className="text-sm" />;
    }

    return (
      <div key={field._id} className={cn("space-y-1.5 rounded-lg", isMissing && "ring-2 ring-red-400 ring-offset-2 p-2 -m-2")}>
        <label className="text-xs font-display font-bold text-gray-600 flex items-center gap-1.5">
          {field.label}{field.required && <span className="text-red-500">*</span>}
        </label>
        {field.helpText && <p className="text-[11px] text-gray-400">{field.helpText}</p>}
        {control}
        {followups.has(field._id) && <p className="text-[11px] text-amber-600">Please include follow-up details with this answer.</p>}
        {isMissing && <p className="text-[11px] text-red-500 font-semibold flex items-center gap-1"><AlertTriangle size={11} />This question is required.</p>}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 bg-[#0F1C2E]/90 z-50 flex flex-col">
      <div className="flex items-center justify-between px-6 py-3 bg-[#0F1C2E] border-b border-white/10">
        <div className="flex items-center gap-3">
          <ClipboardCheck size={18} className="text-[#1E90FF]" />
          <span className="text-white font-display font-bold text-sm">{form.title}</span>
        </div>
        <Button variant="outline" size="sm" onClick={onClose} className="text-white border-white/30 hover:bg-white/10 font-display font-bold text-xs">
          <X size={14} className="mr-1" />Close
        </Button>
      </div>

      <div className="flex-1 overflow-auto flex items-start justify-center p-8 bg-gray-100">
        <div className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl overflow-hidden">
          <div className="bg-[#0F1C2E] px-6 py-4">
            <p className="text-blue-200 text-xs font-body">{form.title}</p>
            <h1 className="text-white font-display font-bold text-lg">{currentPage?.title}</h1>
          </div>
          <div className="p-6 space-y-4 max-h-[600px] overflow-y-auto">
            {currentPage?.items.map((item) => {
              if (item.kind === "instruction") {
                return <div key={item._id} className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-sm text-blue-800">{item.body}</div>;
              }
              if (item.kind === "table") {
                const rows = tableRows[item._id] ?? [];
                const columnIds = item.columns.map((c) => c._id);
                return (
                  <div key={item._id} className="border border-gray-200 rounded-lg overflow-hidden">
                    <div className="bg-gray-50 px-3 py-2 flex items-center justify-between">
                      <span className="text-xs font-display font-bold text-gray-700">{item.title}</span>
                      <button type="button" onClick={() => addTableRow(item._id, columnIds)} className="text-xs font-bold text-[#0047AB] hover:text-[#1E90FF] flex items-center gap-1">
                        <Plus size={12} />Add Row
                      </button>
                    </div>
                    <div className="p-3 overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr>
                            {item.columns.map((c) => <th key={c._id} className="text-left text-gray-400 font-semibold pb-1 pr-3">{c.label}</th>)}
                            <th className="w-6" />
                          </tr>
                        </thead>
                        <tbody>
                          {rows.length === 0 ? (
                            <tr><td colSpan={item.columns.length + 1} className="text-gray-300 italic py-2">No rows yet</td></tr>
                          ) : rows.map((row, i) => (
                            <tr key={i}>
                              {item.columns.map((c) => (
                                <td key={c._id} className="pr-3 pt-1 pb-1.5">
                                  <Input value={row.cells[c._id] ?? ""} onChange={(e) => setTableCell(item._id, i, c._id, e.target.value)} className="text-xs h-8" />
                                </td>
                              ))}
                              <td className="pt-1">
                                <button type="button" onClick={() => removeTableRow(item._id, i)} className="text-gray-300 hover:text-red-500">
                                  <Trash2 size={13} />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              }
              return (
                <div key={item._id} className="space-y-3">
                  {item.title && <p className="text-sm font-semibold text-gray-800">{item.title}</p>}
                  {item.fields.map((f) => renderField(f))}
                </div>
              );
            })}
          </div>
          <div className="border-t border-gray-100 px-6 py-4 flex items-center justify-between bg-gray-50">
            <button
              disabled={pageIndex === 0}
              onClick={handleBack}
              className="text-sm font-display font-bold text-gray-500 hover:text-gray-700 disabled:opacity-30"
            >
              ← Previous
            </button>
            <button
              disabled={isSubmitting}
              onClick={handleNext}
              className="px-6 py-2 bg-[#0047AB] hover:bg-[#1565C0] text-white text-sm font-display font-bold rounded-lg transition-colors disabled:opacity-60"
            >
              {pageIndex >= pages.length - 1 ? (isSubmitting ? "Submitting…" : "Submit") : "Next →"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ──────────────────────────────────────────────────────────────

export default function LMSMyForms() {
  const { role, setRole, effectiveUser } = useLMS();
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [answerSets, setAnswerSets] = useState<AnswerSetRecord[]>([]);
  const [activeForm, setActiveForm] = useState<FormRecord | null>(null);
  const [isOpeningForm, setIsOpeningForm] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!effectiveUser?.id) return;
    setIsLoading(true);
    try {
      const res = await getFormAssignments({ userId: effectiveUser.id });
      const withTitles = await Promise.all(
        res.data.map(async (a) => {
          try {
            const form = await getFormById(a.formId);
            return { ...a, formTitle: form.data.title };
          } catch {
            return { ...a, formTitle: "Untitled Form" };
          }
        })
      );
      setAssignments(withTitles);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Couldn't load your forms.");
    } finally {
      setIsLoading(false);
    }
  }, [effectiveUser?.id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    getAnswerSets()
      .then((res) => setAnswerSets(res.data))
      .catch(() => setAnswerSets([]));
  }, []);

  const sorted = useMemo(
    () => [...assignments].sort((a, b) => (a.displayStatus === "submitted" ? 1 : 0) - (b.displayStatus === "submitted" ? 1 : 0)),
    [assignments]
  );

  async function openForm(assignment: AssignmentRow) {
    setIsOpeningForm(assignment._id);
    try {
      const res = await getFormById(assignment.formId);
      setActiveForm(res.data);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Couldn't open that form.");
    } finally {
      setIsOpeningForm(null);
    }
  }

  return (
    <LMSLayout
      title="My Forms"
      breadcrumbs={[{ label: "Bastion LMS", href: "/lms" }, { label: "Dashboard", href: "/lms/dashboard" }, { label: "My Forms" }]}
      role={role}
      onRoleChange={setRole}
    >
      <div className="space-y-5">
        <div>
          <h2 className="font-display font-extrabold text-white text-3xl uppercase">My Forms</h2>
          <p className="text-white/50 text-sm mt-0.5">Forms assigned to you — fill them out before their due date.</p>
        </div>

        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}
          </div>
        ) : sorted.length === 0 ? (
          <Empty className="bg-white rounded-xl border border-gray-100 py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon" className="bg-gray-50"><ClipboardCheck className="text-gray-300" /></EmptyMedia>
              <EmptyTitle className="text-gray-500 font-semibold">No forms assigned</EmptyTitle>
              <EmptyDescription>Your Company Admin hasn't assigned you any forms yet.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="space-y-2">
            {sorted.map((a) => {
              const status = a.displayStatus ?? "assigned";
              const isSubmitted = status === "submitted";
              return (
                <div key={a._id} className="bg-white rounded-xl border border-gray-100 p-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={cn("w-9 h-9 rounded-lg flex items-center justify-center shrink-0", isSubmitted ? "bg-green-100" : status === "overdue" ? "bg-red-100" : "bg-[#0047AB]/10")}>
                      {isSubmitted ? <CheckCircle2 size={16} className="text-green-600" /> : status === "overdue" ? <AlertCircle size={16} className="text-red-600" /> : <ClipboardCheck size={16} className="text-[#0047AB]" />}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-800 truncate">{a.formTitle}</p>
                      <p className="text-xs text-gray-400 flex items-center gap-1 mt-0.5">
                        <Clock size={11} /> Due {formatDueDate(a.dueDate)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <Badge className={cn("border-transparent text-[10px] font-bold uppercase tracking-wide", STATUS_BADGE[status] ?? "bg-gray-100 text-gray-500")}>
                      {STATUS_LABEL[status] ?? status}
                    </Badge>
                    {!isSubmitted && (
                      <Button
                        size="sm"
                        onClick={() => openForm(a)}
                        disabled={isOpeningForm === a._id}
                        className="bg-[#0047AB] hover:bg-[#1E90FF] text-white text-xs font-bold h-auto py-1.5"
                      >
                        {isOpeningForm === a._id ? "Opening…" : "Fill Out"}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {activeForm && (
        <FillFormModal
          form={activeForm}
          answerSets={answerSets}
          onClose={() => setActiveForm(null)}
          onSubmitted={() => { setActiveForm(null); load(); }}
        />
      )}
    </LMSLayout>
  );
}
