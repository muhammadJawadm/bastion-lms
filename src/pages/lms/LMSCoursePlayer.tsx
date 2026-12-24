/**
 * @file LMSCoursePlayer.tsx
 * @description Learner-facing course player for the Bastion LMS. A course is a
 * list of lessons, each a list of blocks ("pages"); the player flattens them
 * into one sequence.
 *
 * The server decides credit. Quiz answers and sign-offs are saved as they're
 * given and scored there; reaching the end asks the server to complete the
 * course, which it refuses for unanswered or failed quizzes and unpublished
 * courses. A completed course opens read-only for review.
 */

import { useState, useMemo, useCallback, useEffect } from "react";
import { Link, useParams } from "wouter";
import {
  ChevronLeft, ChevronRight,
  CheckCircle2, Lock, FileText, Type, Video, Award, Loader2,
  ExternalLink, Layers, BookOpen, AlertCircle,
} from "lucide-react";
import { useLMS } from "./LMSContext";
import { LMSLayout } from "./LMSLayout";
import { LoadError } from "./components/LoadError";
import { FillInTheBlankViewer, DragDropViewer } from "./builder/InteractiveQuestions";
import {
  getCourseById, getEnrollments, updateEnrollment, submitEnrollmentResponse,
  ApiError, type Course, type LessonBlock, type EnrollmentRecord, type CompletionResult,
} from "@/lib/api";
import { toast } from "sonner";
import type {
  CanvasSlideData, CanvasElement, CanvasTextElement,
  CanvasImageElement, CanvasVideoElement,
  FillInTheBlankData, DragDropData, VideoBlockData, PdfBlockData, TextBlockData,
  QuizQuestion, ChecklistBlockData, AcknowledgmentBlockData, PolicyAckBlockData, SignatureBlockData,
} from "./builder/types";

/** Every lesson's blocks, flattened into one ordered, navigable sequence of pages. */
function flattenPages(course: Course) {
  return (course.lessons ?? []).flatMap((l) =>
    [...(l.blocks ?? [])]
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((block) => ({ lessonId: l._id, lessonTitle: l.title, block }))
  );
}

// ─── Icon / colour maps ───────────────────────────────────────────────────────

/** Maps block type to a Lucide icon component for the sidebar. Falls back to a generic icon for types not explicitly listed. */
const typeIcon: Record<string, React.ElementType> = {
  video: Video,
  pdf: FileText,
  text: Type,
  canvas_slide: Layers,
  quiz_fitb: BookOpen,
  quiz_dragdrop: BookOpen,
  quiz_question: CheckCircle2,
};

/** Maps block type to a Tailwind text-colour class. */
const typeColor: Record<string, string> = {
  video: "text-[#1E90FF]",
  pdf: "text-[#00A3FF]",
  text: "text-purple-500",
  canvas_slide: "text-amber-500",
  quiz_fitb: "text-teal-500",
  quiz_dragdrop: "text-teal-500",
  quiz_question: "text-green-500",
};

// ─── Sub-components ───────────────────────────────────────────────────────────

/** Renders a YouTube, Vimeo, or direct video URL as an embedded player. */
function VideoEmbed({ url }: { url: string }) {
  const ytMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (ytMatch) {
    return (
      <iframe
        className="w-full h-full"
        src={`https://www.youtube.com/embed/${ytMatch[1]}?rel=0`}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowFullScreen
        title="Video lesson"
      />
    );
  }
  const vimeoMatch = url.match(/vimeo\.com\/(\d+)/);
  if (vimeoMatch) {
    return (
      <iframe
        className="w-full h-full"
        src={`https://player.vimeo.com/video/${vimeoMatch[1]}`}
        allow="autoplay; fullscreen; picture-in-picture"
        allowFullScreen
        title="Vimeo lesson"
      />
    );
  }
  return <video className="w-full h-full" controls src={url} />;
}

/** Renders a single canvas element (text, image, or video) positioned on the slide. */
function CanvasElementRenderer({ el }: { el: CanvasElement }) {
  const style: React.CSSProperties = {
    position: "absolute",
    left: `${el.x}%`,
    top: `${el.y}%`,
    width: `${el.w}%`,
    height: `${el.h}%`,
    zIndex: el.zIndex ?? 1,
  };

  if (el.type === "text") {
    const t = el as CanvasTextElement;
    return (
      <div
        style={{
          ...style,
          fontFamily: t.fontFamily ?? "inherit",
          fontSize: t.fontSize ?? 16,
          fontWeight: t.fontWeight ?? "normal",
          fontStyle: t.italic ? "italic" : "normal",
          textDecoration: t.underline ? "underline" : "none",
          textAlign: (t.align as React.CSSProperties["textAlign"]) ?? "left",
          color: t.color ?? "#ffffff",
          lineHeight: 1.4,
          overflow: "hidden",
          padding: "4px",
        }}
      >
        {t.content}
      </div>
    );
  }

  if (el.type === "image") {
    const img = el as CanvasImageElement;
    return (
      <img
        src={img.url}
        alt={img.alt ?? ""}
        style={{ ...style, objectFit: "cover" }}
        draggable={false}
      />
    );
  }

  if (el.type === "video") {
    const v = el as CanvasVideoElement;
    return (
      <div style={style}>
        <VideoEmbed url={v.url} />
      </div>
    );
  }

  return null;
}

/** Renders a canvas slide in read-only (learner) mode. */
function CanvasSlideViewer({ data }: { data: CanvasSlideData }) {
  return (
    <div className="w-full" style={{ aspectRatio: "16/9", position: "relative" }}>
      <div
        className="absolute inset-0 rounded-lg overflow-hidden"
        style={{
          backgroundColor: data.background?.color ?? "#0F1C2E",
          backgroundImage: data.background?.imageUrl ? `url(${data.background.imageUrl})` : undefined,
          backgroundSize: "cover",
          backgroundPosition: "center",
        }}
      >
        {data.background?.imageUrl && (
          <div
            className="absolute inset-0"
            style={{ backgroundColor: `rgba(0,0,0,${data.background.overlayOpacity ?? 0.4})` }}
          />
        )}
      </div>
      {data.elements?.map((el) => (
        <CanvasElementRenderer key={el.id} el={el} />
      ))}
    </div>
  );
}

// ─── Questions ───────────────────────────────────────────────────────────────
// Every viewer is driven by the saved response: unanswered pages are open,
// answered ones show what the learner chose and can't be changed. The server
// scores quiz answers; the colours here are only feedback.

type SaveResponse = (response: unknown) => void;

const same = (a: unknown, b: unknown) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

function Verdict({ correct, explanation }: { correct: boolean; explanation?: string }) {
  return (
    <div className="mt-4 space-y-2">
      <p className={`text-sm font-bold ${correct ? "text-green-400" : "text-red-400"}`}>{correct ? "Correct!" : "Not quite."}</p>
      {explanation && <p className="text-white/60 text-xs leading-relaxed">{explanation}</p>}
    </div>
  );
}

function SubmitButton({ disabled, onClick, label = "Submit Answer" }: { disabled: boolean; onClick: () => void; label?: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="mt-4 bg-[#0047AB] hover:bg-[#1E90FF] disabled:opacity-40 text-white font-bold text-sm uppercase tracking-wide px-6 py-2.5 rounded-lg transition-colors"
    >
      {label}
    </button>
  );
}

const optionClass = (submitted: boolean, isSelected: boolean, isRight: boolean) =>
  `w-full text-left text-sm px-4 py-3 rounded-xl border-2 transition-all font-medium ${
    submitted
      ? isRight ? "border-green-400 bg-green-400/10 text-green-300"
      : isSelected ? "border-red-400 bg-red-400/10 text-red-300"
      : "border-white/10 text-white/50"
      : isSelected ? "border-[#1E90FF] bg-[#1E90FF]/10 text-white" : "border-white/15 hover:border-white/30 text-white/80"
  }`;

/** A choice question (multiple choice, select all, true/false, …). */
function ChoiceViewer({ question, saved, onSave }: { question: QuizQuestion; saved?: { selected?: number[] }; onSave: SaveResponse }) {
  const [picked, setPicked] = useState<number[]>([]);
  const submitted = Boolean(saved);
  const selected = saved?.selected ?? picked;
  const options = question.type === "true_false" ? ["True", "False"] : question.options;
  const isMulti = question.type === "select_all" || question.correctIndices.length > 1;
  const isCorrect = selected.length === question.correctIndices.length && selected.every((i) => question.correctIndices.includes(i));

  const toggle = (i: number) => {
    if (submitted) return;
    if (isMulti) setPicked((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]));
    else setPicked([i]);
  };

  return (
    <div className="w-full max-w-lg mx-auto text-left">
      {question.imageUrl && <img src={question.imageUrl} alt="" className="w-full rounded-lg mb-4" />}
      <p className="text-white font-semibold text-lg mb-1">{question.question}</p>
      <p className="text-white/50 text-xs mb-4">{isMulti ? "Select all that apply." : "Select one answer."}</p>
      <div className="space-y-2" role={isMulti ? "group" : "radiogroup"}>
        {options.map((opt, i) => (
          <button
            key={i}
            onClick={() => toggle(i)}
            disabled={submitted}
            role={isMulti ? "checkbox" : "radio"}
            aria-checked={selected.includes(i)}
            className={optionClass(submitted, selected.includes(i), question.correctIndices.includes(i))}
          >
            <span className="font-bold mr-2">{String.fromCharCode(65 + i)}.</span> {opt}
          </button>
        ))}
      </div>
      {submitted
        ? <Verdict correct={isCorrect} explanation={question.explanation} />
        : <SubmitButton disabled={picked.length === 0} onClick={() => onSave({ selected: picked })} />}
    </div>
  );
}

/** Pair each left-hand item with its right-hand value. */
function MatchViewer({ prompt, pairs, saved, onSave }: { prompt?: string; pairs: { left: string; right: string }[]; saved?: { matches?: string[] }; onSave: SaveResponse }) {
  const [picked, setPicked] = useState<string[]>(() => pairs.map(() => ""));
  const submitted = Boolean(saved);
  const matches = saved?.matches ?? picked;
  // alphabetical, so the order gives nothing away and doesn't reshuffle
  const choices = useMemo(() => pairs.map((p) => p.right).sort((a, b) => a.localeCompare(b)), [pairs]);

  return (
    <div className="w-full max-w-lg mx-auto text-left">
      {prompt && <p className="text-white font-semibold text-lg mb-4">{prompt}</p>}
      <div className="space-y-2">
        {pairs.map((pair, i) => (
          <label key={i} className="flex items-center gap-3 text-sm text-white">
            <span className="flex-1">{pair.left}</span>
            <select
              value={matches[i] ?? ""}
              disabled={submitted}
              onChange={(e) => setPicked((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
              className={`flex-1 rounded-lg bg-[#1a2942] border-2 px-3 py-2 ${submitted ? (same(matches[i], pair.right) ? "border-green-400" : "border-red-400") : "border-white/20"}`}
            >
              <option value="">Choose…</option>
              {choices.map((c, j) => <option key={j} value={c}>{c}</option>)}
            </select>
          </label>
        ))}
      </div>
      {submitted
        ? <Verdict correct={pairs.every((p, i) => same(matches[i], p.right))} />
        : <SubmitButton disabled={picked.some((v) => !v)} onClick={() => onSave({ matches: picked })} />}
    </div>
  );
}

/** A typed or true/false answer (canvas true/false, numbers and words quizzes). */
function ValueViewer({ prompt, kind, saved, isRight, explanation, onSave }: {
  prompt: string;
  kind: "boolean" | "number" | "text";
  saved?: { value?: unknown };
  isRight: (value: unknown) => boolean;
  explanation?: string;
  onSave: SaveResponse;
}) {
  const [text, setText] = useState("");
  const submitted = Boolean(saved);
  return (
    <div className="w-full max-w-lg mx-auto text-left">
      <p className="text-white font-semibold text-lg mb-4">{prompt}</p>
      {kind === "boolean" ? (
        <div className="space-y-2">
          {[true, false].map((value) => (
            <button key={String(value)} disabled={submitted} onClick={() => onSave({ value })}
              className={optionClass(submitted, saved?.value === value, isRight(value))}>
              {value ? "True" : "False"}
            </button>
          ))}
        </div>
      ) : (
        <input
          type={kind}
          value={submitted ? String(saved?.value ?? "") : text}
          disabled={submitted}
          onChange={(e) => setText(e.target.value)}
          className="w-full rounded-lg bg-white/10 border-2 border-white/20 text-white px-3 py-2"
        />
      )}
      {submitted ? <Verdict correct={isRight(saved?.value)} explanation={explanation} />
        : kind !== "boolean" && <SubmitButton disabled={!text.trim()} onClick={() => onSave({ value: kind === "number" ? Number(text) : text })} />}
    </div>
  );
}

/** Checklist, acknowledgment, policy and typed-signature pages. */
function SignOffViewer({ block, saved, onSave }: {
  block: LessonBlock;
  saved?: { checked?: string[]; accepted?: boolean; name?: string };
  onSave: SaveResponse;
}) {
  const data = block.data as unknown as Partial<ChecklistBlockData & AcknowledgmentBlockData & PolicyAckBlockData & SignatureBlockData>;
  const [checked, setChecked] = useState<string[]>([]);
  const [accepted, setAccepted] = useState(false);
  const [name, setName] = useState("");
  const done = Boolean(saved);
  const needsTick = block.type === "acknowledgment" || block.type === "policy_ack";
  const needsName = block.type === "signature" || (block.type === "policy_ack" && Boolean(data.requireSignature));
  const items = data.items ?? [];
  const ready =
    block.type === "checklist"
      ? items.every((item) => !(data.requireAll || item.required) || checked.includes(item.id))
      : (!needsName || name.trim().length > 1) && (!needsTick || accepted);

  const confirm = () => {
    if (block.type === "checklist") onSave({ checked });
    else onSave({ ...(needsTick ? { accepted } : {}), ...(needsName ? { name: name.trim() } : {}) });
  };

  return (
    <div className="w-full max-w-lg bg-white rounded-xl p-5 text-left space-y-3 text-gray-800">
      <p className="font-display font-bold uppercase text-sm text-[#0F1C2E]">
        {data.policyTitle ?? data.title ?? (block.type === "signature" ? "Signature" : "Please confirm")}
      </p>
      {data.supportingMediaUrl && <img src={data.supportingMediaUrl} alt="" className="max-h-48 rounded-lg" />}
      {data.policyText && <div className="max-h-40 overflow-y-auto border border-gray-200 rounded p-3 text-xs whitespace-pre-wrap">{data.policyText}</div>}
      {(data.statement || data.prompt) && <p className="text-sm">{data.statement ?? data.prompt}</p>}
      {block.type === "checklist" && items.map((item) => (
        <label key={item.id} className="flex items-center gap-3 text-sm">
          <input type="checkbox" className="accent-[#0047AB]" disabled={done}
            checked={(saved?.checked ?? checked).includes(item.id)}
            onChange={(e) => setChecked((prev) => (e.target.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id)))} />
          {item.text}{(data.requireAll || item.required) && <span className="text-red-500">*</span>}
        </label>
      ))}
      {needsTick && (
        <label className="flex items-center gap-2 text-sm font-bold">
          <input type="checkbox" className="accent-[#0047AB]" disabled={done} checked={saved?.accepted ?? accepted} onChange={(e) => setAccepted(e.target.checked)} />
          {data.checkboxLabel || "I acknowledge"}
        </label>
      )}
      {needsName && (
        <label className="block text-xs font-bold text-gray-600">
          {data.label || "Full Name"}
          <input type="text" disabled={done} value={saved?.name ?? name} onChange={(e) => setName(e.target.value)}
            placeholder="Type your full name" className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-normal" />
        </label>
      )}
      {done ? (
        <p className="text-sm font-bold text-green-600 flex items-center gap-1"><CheckCircle2 className="w-4 h-4" /> Saved</p>
      ) : (
        <SubmitButton label="Confirm" disabled={!ready} onClick={confirm} />
      )}
    </div>
  );
}

// ─── Page dispatch ───────────────────────────────────────────────────────────

/** Whether the learner has to answer or confirm something before moving on. */
function needsResponse(block: LessonBlock): boolean {
  const data = (block.data ?? {}) as Record<string, any>;
  switch (block.type) {
    case "acknowledgment":
    case "policy_ack":
    case "signature":
      return true;
    case "checklist":
      return (data.items ?? []).some((item: { required?: boolean }) => data.requireAll || item.required);
    case "quiz_question":
      return Boolean(data.question) && (data.question.type !== "fill_blank" || Boolean(data.fillBlank));
    case "quiz_multiple_choice":
      return typeof data.question === "object" || Boolean(data.options?.length);
    case "quiz_fitb":
    case "quiz_dragdrop":
      return Boolean(data.correctAnswers?.length);
    case "quiz_match":
      return Boolean(data.pairs?.length);
    case "quiz_true_false":
    case "quiz_numbers":
    case "quiz_words":
      return true;
    default:
      return false;
  }
}

const Scroll = ({ children }: { children: React.ReactNode }) => (
  <div className="absolute inset-0 overflow-y-auto p-6 pt-14 flex">
    <div className="m-auto w-full flex justify-center">{children}</div>
  </div>
);

const Notice = ({ tone, title, children }: { tone: string; title?: string; children: React.ReactNode }) => (
  <div className={`w-full max-w-xl rounded-xl border-2 p-4 text-left ${tone}`}>
    {title && <p className="font-display font-bold uppercase text-sm mb-1">{title}</p>}
    <div className="text-sm whitespace-pre-wrap">{children}</div>
  </div>
);

/** Generic page content renderer, dispatched on block.type. */
function BlockViewer({ block, saved, onSave }: { block: LessonBlock; saved?: unknown; onSave: SaveResponse }) {
  const data = (block.data ?? {}) as Record<string, any>;
  const response = saved as any;

  switch (block.type) {
    case "video": {
      const d = block.data as VideoBlockData;
      return d?.url ? <VideoEmbed url={d.url} /> : null;
    }
    case "pdf": {
      const d = block.data as PdfBlockData;
      return (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-white gap-4 p-8">
          <FileText className="w-16 h-16 text-[#1E90FF]" />
          <p className="text-lg font-semibold">{d?.title ?? "Document"}</p>
          {d?.url && (
            <a
              href={d.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 bg-[#0047AB] hover:bg-[#1E90FF] text-white font-bold text-sm uppercase tracking-wide px-6 py-3 rounded-lg transition-colors"
            >
              <ExternalLink className="w-4 h-4" /> Open PDF
            </a>
          )}
        </div>
      );
    }
    case "text": {
      const d = block.data as TextBlockData;
      return (
        <div className="absolute inset-0 overflow-y-auto text-white p-8 pt-14 text-sm leading-relaxed">
          <div className="max-w-2xl mx-auto prose prose-invert" dangerouslySetInnerHTML={{ __html: d?.html ?? "No content available." }} />
        </div>
      );
    }
    case "canvas_slide":
      return (
        <div className="absolute inset-0 flex items-center justify-center p-4">
          <CanvasSlideViewer data={block.data as CanvasSlideData} />
        </div>
      );
    case "image":
      return (
        <Scroll>
          <figure className="text-center">
            {data.url && <img src={data.url} alt={data.alt ?? ""} className="max-h-72 mx-auto rounded-lg" />}
            {data.caption && <figcaption className="text-white/60 text-xs mt-2">{data.caption}</figcaption>}
          </figure>
        </Scroll>
      );
    case "resource":
      return (
        <Scroll>
          <Notice tone="bg-orange-50 border-orange-200 text-orange-900" title={data.title ?? "Resource"}>
            {data.description}
            {data.url && <a href={data.url} target="_blank" rel="noopener noreferrer" className="block mt-2 font-bold underline">Open resource</a>}
          </Notice>
        </Scroll>
      );
    case "callout":
      return <Scroll><Notice tone="bg-sky-50 border-sky-200 text-sky-900" title={data.title}>{data.body}</Notice></Scroll>;
    case "warning":
      return <Scroll><Notice tone="bg-yellow-50 border-yellow-300 text-yellow-900" title={data.title || String(data.variant ?? "Warning")}>{data.body}</Notice></Scroll>;
    case "safety_tip":
      return <Scroll><Notice tone="bg-amber-50 border-amber-200 text-amber-900" title="Safety tip">{data.tip}</Notice></Scroll>;
    case "assignment":
      return (
        <Scroll>
          <Notice tone="bg-sky-50 border-sky-200 text-sky-900" title={data.title ?? "Assignment"}>
            {data.instructions}
            <p className="mt-3 text-xs italic">Submitting work online isn't available yet. Hand it to your supervisor as instructed.</p>
          </Notice>
        </Scroll>
      );
    case "checklist":
    case "acknowledgment":
    case "policy_ack":
    case "signature":
      return <Scroll><SignOffViewer block={block} saved={response} onSave={onSave} /></Scroll>;
    case "quiz_fitb":
      return (
        <Scroll>
          <FillInTheBlankViewer data={block.data as FillInTheBlankData} initialAnswers={response?.blanks} onAnswer={(_, blanks) => onSave({ blanks })} />
        </Scroll>
      );
    case "quiz_dragdrop":
      return (
        <Scroll>
          <div className="bg-white rounded-xl w-full max-w-xl">
            <DragDropViewer data={block.data as DragDropData} initialAnswers={response?.blanks} onAnswer={(_, blanks) => onSave({ blanks })} />
          </div>
        </Scroll>
      );
    case "quiz_question":
    case "quiz_multiple_choice": {
      const { question, fillBlank, options, correctOptionId, explanation } = data;
      if (question && typeof question === "object") {
        const q = question as QuizQuestion;
        if (q.type === "fill_blank") {
          return fillBlank ? (
            <Scroll>
              <div className="bg-white rounded-xl w-full max-w-xl p-2 text-left">
                {q.question && <p className="px-4 pt-3 font-semibold text-gray-800">{q.question}</p>}
                <DragDropViewer data={fillBlank as DragDropData} initialAnswers={response?.blanks} onAnswer={(_, blanks) => onSave({ blanks })} />
              </div>
            </Scroll>
          ) : null;
        }
        if (q.type === "match" && q.matchPairs?.length) {
          return <Scroll><MatchViewer prompt={q.question} pairs={q.matchPairs} saved={response} onSave={onSave} /></Scroll>;
        }
        return <Scroll><ChoiceViewer question={q} saved={response} onSave={onSave} /></Scroll>;
      }
      // canvas-style multiple choice
      if (!options?.length) return null;
      const choices = options as { id: string; text: string }[];
      const asQuestion: QuizQuestion = {
        id: block._id, type: "multiple_choice", question: String(question ?? ""), explanation,
        options: choices.map((o) => o.text), correctIndices: [choices.findIndex((o) => o.id === correctOptionId)],
      };
      const chosen = response ? { selected: [choices.findIndex((o) => o.id === response.optionId)] } : undefined;
      return (
        <Scroll>
          <ChoiceViewer question={asQuestion} saved={chosen}
            onSave={(r) => onSave({ optionId: choices[(r as { selected: number[] }).selected[0]]?.id })} />
        </Scroll>
      );
    }
    case "quiz_match":
      return <Scroll><MatchViewer prompt={data.title} pairs={data.pairs ?? []} saved={response} onSave={onSave} /></Scroll>;
    case "quiz_true_false":
      return <Scroll><ValueViewer prompt={data.question} kind="boolean" saved={response} isRight={(v) => v === data.correct} explanation={data.explanation} onSave={onSave} /></Scroll>;
    case "quiz_numbers":
      return <Scroll><ValueViewer prompt={data.question} kind="number" saved={response} isRight={(v) => Math.abs(Number(v) - data.answer) <= (data.tolerance ?? 0)} onSave={onSave} /></Scroll>;
    case "quiz_words":
      return <Scroll><ValueViewer prompt={data.question} kind="text" saved={response} isRight={(v) => (data.caseSensitive ? String(v).trim() === String(data.answer).trim() : same(v, data.answer))} onSave={onSave} /></Scroll>;
    default:
      return (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-white/40 gap-3 p-8 text-center">
          <AlertCircle className="w-12 h-12" />
          <p className="text-sm">This content type ("{block.type}") isn't supported in playback yet.</p>
        </div>
      );
  }
}

// ─── Main Component ───────────────────────────────────────────────────────────

/**
 * LMSCoursePlayer — full learner-facing course playback experience.
 * Route: /lms/courses/:id
 */
export default function LMSCoursePlayer() {
  const { role, setRole, user } = useLMS();
  const params = useParams<{ id?: string }>();
  const courseId = params.id;

  const [course, setCourse] = useState<Course | null>(null);
  const [enrollment, setEnrollment] = useState<EnrollmentRecord | null>(null);
  const [responses, setResponses] = useState<Record<string, unknown>>({});
  /** Pages finished, by block id. */
  const [done, setDone] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [result, setResult] = useState<CompletionResult | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const loadCourse = useCallback(async () => {
    if (!courseId) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setLoadError(null);
    setResult(null);
    try {
      const res = await getCourseById(courseId);
      let mine: EnrollmentRecord | null = null;
      if (user?.id) {
        const enrollRes = await getEnrollments({ userId: user.id, courseId });
        // newest first: a reassigned course has an older, completed record too
        mine = [...enrollRes.data].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
      }
      const all = flattenPages(res.data);
      const completedIds = new Set(mine?.completedBlockIds ?? []);
      // records saved before pages were tracked only have a percentage
      if (mine && completedIds.size === 0 && mine.progressPct > 0 && !mine.responses?.length) {
        all.slice(0, Math.floor((Math.min(mine.progressPct, 99) / 100) * all.length)).forEach((p) => completedIds.add(p.block._id));
      }
      const firstUndone = all.findIndex((p) => !completedIds.has(p.block._id));
      const finished = mine?.status === "completed" || mine?.status === "waived";

      setCourse(res.data);
      setEnrollment(mine);
      setDone(completedIds);
      setResponses(Object.fromEntries((mine?.responses ?? []).map((r) => [r.blockId, r.response])));
      // resume where the learner stopped; a completed course reviews from the start
      setActivePageIdx(finished || !mine ? 0 : firstUndone >= 0 ? firstUndone : Math.max(all.length - 1, 0));
    } catch (err) {
      setCourse(null);
      setLoadError(err instanceof ApiError ? err.message : "Couldn't load this course.");
    } finally {
      setIsLoading(false);
    }
  }, [courseId, user?.id]);

  useEffect(() => {
    loadCourse();
  }, [loadCourse]);

  const lessons = course?.lessons ?? [];
  const pages = useMemo(() => (course ? flattenPages(course) : []), [course]);
  const totalPages = pages.length;
  const currentPage = pages[activePageIdx];
  const currentId = currentPage?.block._id ?? "";

  const isReview = enrollment?.status === "completed" || enrollment?.status === "waived";
  /** Only an open assignment records anything; review and admin look-throughs don't. */
  const isLive = Boolean(enrollment) && !isReview;
  const firstUndone = pages.findIndex((p) => !done.has(p.block._id));
  const othersDone = pages.every((p) => p.block._id === currentId || done.has(p.block._id));
  const mustAnswer = isLive && Boolean(currentPage) && needsResponse(currentPage.block) && !responses[currentId];
  const progress = isReview ? 100 : enrollment ? enrollment.progressPct ?? 0 : totalPages ? Math.round((activePageIdx / totalPages) * 100) : 0;
  const doneCount = isReview ? totalPages : pages.filter((p) => done.has(p.block._id)).length;

  const saveResponse = useCallback(async (response: unknown) => {
    if (!currentId) return;
    if (!enrollment || !isLive) {
      setResponses((prev) => ({ ...prev, [currentId]: response }));
      return;
    }
    try {
      const res = await submitEnrollmentResponse(enrollment._id, { blockId: currentId, response });
      setResponses((prev) => ({ ...prev, [currentId]: res.data.response }));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Couldn't save your answer. Please try again.");
    }
  }, [currentId, enrollment, isLive]);

  const handleNext = async () => {
    if (!currentPage || mustAnswer || isSaving) return;
    const isLast = activePageIdx >= totalPages - 1;

    if (!isLive || !enrollment || (done.has(currentId) && !othersDone)) {
      if (!isLast) setActivePageIdx(activePageIdx + 1);
      else if (isLive && firstUndone >= 0) setActivePageIdx(firstUndone);
      return;
    }

    const finishing = othersDone;
    const nextDone = new Set(done).add(currentId);
    const pct = finishing ? 100 : Math.min(99, Math.round((nextDone.size / totalPages) * 100));
    setIsSaving(true);
    try {
      const res = await updateEnrollment(enrollment._id, { completedBlockId: currentId, progressPct: pct });
      setEnrollment(res.data);
      const outcome = res.completion;
      if (!finishing) {
        setDone(nextDone);
        setActivePageIdx(isLast ? pages.findIndex((p) => !nextDone.has(p.block._id)) : activePageIdx + 1);
      } else if (!outcome || outcome.completed) {
        setDone(nextDone);
        setResult(outcome ?? { completed: true });
      } else if (outcome.reason === "failed") {
        setResult(outcome);
      } else {
        toast.error(outcome.message ?? "This course can't be completed yet.");
        const missing = pages.findIndex((p) => outcome.missingBlockIds?.includes(p.block._id));
        if (missing >= 0) {
          setDone(new Set(Array.from(nextDone).filter((id) => !outcome.missingBlockIds?.includes(id))));
          setActivePageIdx(missing);
        }
      }
    } catch (err) {
      // stay on this page: nothing was recorded
      toast.error(err instanceof ApiError ? err.message : "Couldn't save your progress. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const handlePrev = () => setActivePageIdx((i) => Math.max(0, i - 1));

  // ── Render guards ─────────────────────────────────────────────────────────

  const shell = (crumb: string, children: React.ReactNode) => (
    <LMSLayout
      title="Course Player"
      breadcrumbs={[{ label: "My Training", href: "/lms/my-training" }, { label: crumb }]}
      role={role}
      onRoleChange={setRole}
    >
      {children}
    </LMSLayout>
  );

  if (!courseId) {
    return shell("Course", (
      <div className="flex flex-col items-center justify-center h-64 text-center">
        <Video className="w-12 h-12 text-gray-200 mb-3" />
        <p className="text-gray-400 font-semibold">No course selected</p>
        <Link href="/lms/my-training">
          <button className="mt-4 text-[#0047AB] text-sm font-bold hover:underline">← Back to My Training</button>
        </Link>
      </div>
    ));
  }

  if (isLoading) {
    return shell("Loading...", (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-[#0047AB]" />
      </div>
    ));
  }

  if (!course) {
    return shell("Unavailable", <LoadError message={loadError ?? "Course not found"} onRetry={loadCourse} />);
  }

  // ── Main render ───────────────────────────────────────────────────────────

  const passed = result?.completed === true;
  const failed = result?.reason === "failed";

  return shell(course.title, (
    <div className="space-y-4">
      {isReview && !result && <div className="bg-green-50 border border-green-200 text-green-800 text-sm rounded-xl px-4 py-3">You completed this course. Reviewing it doesn't change your record.</div>}
      {!enrollment && <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-xl px-4 py-3">This course isn't assigned to you, so nothing you do here is recorded.</div>}

      <div className="flex flex-col lg:flex-row gap-6 h-full">

        {/* ── Main content area ─────────────────────────────────────────── */}
        <div className="flex-1 min-w-0 space-y-4">

          {/* Media / Canvas player */}
          <div className="bg-[#0F1C2E] rounded-xl overflow-hidden">
            <div className="relative w-full min-h-96" style={{ aspectRatio: "16/9" }}>
              {passed ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-white gap-4">
                  <Award className="w-16 h-16 text-green-400" />
                  <p className="text-xl font-bold uppercase">Course Complete!</p>
                  {result?.passScore != null && <p className="text-white/80">You scored {result.score}%. {result.passScore}% was needed.</p>}
                  {course.issuesCertificate && <p className="text-white/60 text-sm">Your certificate is in My Training.</p>}
                  <Link href="/lms/my-training">
                    <button className="bg-[#0047AB] hover:bg-[#1E90FF] text-white font-bold text-sm uppercase tracking-wide px-6 py-3 rounded-lg transition-colors">
                      Back to My Training
                    </button>
                  </Link>
                </div>
              ) : failed ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-white gap-4 p-6 text-center">
                  <AlertCircle className="w-16 h-16 text-red-400" />
                  <p className="text-xl font-bold uppercase">Not passed</p>
                  <p className="text-white/80">You scored {result?.score}%. {result?.passScore}% is needed.</p>
                  <button onClick={loadCourse} className="bg-[#0047AB] hover:bg-[#1E90FF] text-white font-bold text-sm uppercase tracking-wide px-6 py-3 rounded-lg transition-colors">
                    Retake quiz
                  </button>
                </div>
              ) : currentPage ? (
                <BlockViewer
                  key={`${currentId}:${responses[currentId] ? "answered" : "open"}`}
                  block={currentPage.block}
                  saved={responses[currentId]}
                  onSave={saveResponse}
                />
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-white/40 gap-3">
                  <BookOpen className="w-16 h-16" />
                  <p className="text-sm">This course has no content yet.</p>
                </div>
              )}

              {!result && totalPages > 0 && (
                <div className="absolute top-4 left-4 bg-black/50 backdrop-blur-sm text-white text-xs font-semibold px-3 py-1.5 rounded-full">
                  Page {activePageIdx + 1} of {totalPages}
                </div>
              )}
            </div>

            {/* Overall progress bar */}
            <div className="px-4 py-2">
              <div className="h-1 bg-white/10 rounded-full overflow-hidden">
                <div className="h-full bg-[#0047AB] rounded-full transition-all" style={{ width: `${progress}%` }} />
              </div>
            </div>
          </div>

          {/* Lesson info + navigation */}
          {!result && currentPage && (
            <div className="bg-white rounded-xl border border-gray-100 p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-[#1E90FF] text-xs font-bold uppercase tracking-wide mb-1">
                    {course.category?.replace("_", " ")}
                  </div>
                  <h2 className="font-display font-bold text-[#0F1C2E] text-2xl uppercase">
                    {currentPage.lessonTitle ?? course.title}
                  </h2>
                </div>
                <div className="shrink-0 text-center">
                  <div className="font-display font-extrabold text-3xl text-[#0F1C2E]">{progress}%</div>
                  <div className="text-xs text-gray-400">Complete</div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  onClick={handlePrev}
                  disabled={activePageIdx === 0}
                  className="flex items-center gap-1.5 border border-gray-200 text-gray-600 hover:border-gray-300 disabled:opacity-40 text-sm font-semibold px-4 py-2 rounded-lg transition-colors"
                >
                  <ChevronLeft className="w-4 h-4" /> Previous
                </button>
                <button
                  onClick={handleNext}
                  disabled={mustAnswer || isSaving || (!isLive && activePageIdx >= totalPages - 1)}
                  className="flex items-center gap-1.5 bg-[#0047AB] hover:bg-[#1E90FF] disabled:opacity-40 text-white text-sm font-bold uppercase tracking-wide px-5 py-2 rounded-lg transition-colors"
                >
                  {isLive && othersDone ? "Complete Course" : "Next"}
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <ChevronRight className="w-4 h-4" />}
                </button>
                {mustAnswer && <p className="text-xs text-gray-500" role="status">Answer this page to continue.</p>}
              </div>
            </div>
          )}
        </div>

        {/* ── Lesson Sidebar ────────────────────────────────────────────── */}
        <div className="lg:w-72 xl:w-80 shrink-0">
          <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-100">
              <h3 className="font-display font-bold text-[#0F1C2E] text-lg uppercase">Course Content</h3>
              <div className="flex items-center gap-2 mt-1">
                <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full bg-[#0047AB] rounded-full" style={{ width: `${progress}%` }} />
                </div>
                <span className="text-xs font-bold text-gray-500">{doneCount}/{totalPages}</span>
              </div>
            </div>

            {lessons.length > 0 ? (
              <div className="divide-y divide-gray-50">
                {lessons.map((lesson) => {
                  const lessonPages = pages.filter((p) => p.lessonId === lesson._id);
                  if (lessonPages.length === 0) return null;
                  return (
                    <div key={lesson._id}>
                      <div className="px-4 py-2 bg-gray-50 text-xs font-bold text-gray-500 uppercase tracking-widest">
                        {lesson.title}
                      </div>
                      {lessonPages.map((p) => {
                        const pageIdx = pages.indexOf(p);
                        const Icon = typeIcon[p.block.type] ?? Type;
                        const isActive = pageIdx === activePageIdx && !result;
                        const isCompleted = isReview || passed || done.has(p.block._id);
                        const isLocked = isLive && !isCompleted && firstUndone >= 0 && pageIdx > firstUndone;
                        return (
                          <button
                            key={p.block._id}
                            onClick={() => !isLocked && !result && setActivePageIdx(pageIdx)}
                            disabled={isLocked}
                            className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-colors ${
                              isActive ? "bg-[#0047AB]/5 border-l-2 border-[#0047AB]" : isLocked ? "opacity-40 cursor-not-allowed" : "hover:bg-gray-50"
                            }`}
                          >
                            <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
                              isCompleted ? "bg-green-100" : isActive ? "bg-[#0047AB]/10" : "bg-gray-100"
                            }`}>
                              {isCompleted ? (
                                <CheckCircle2 className="w-4 h-4 text-green-500" />
                              ) : isLocked ? (
                                <Lock className="w-3.5 h-3.5 text-gray-400" />
                              ) : (
                                <Icon className={`w-3.5 h-3.5 ${isActive ? "text-[#1E90FF]" : (typeColor[p.block.type] ?? "text-gray-400")}`} />
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className={`text-xs font-semibold truncate ${isActive ? "text-[#1E90FF]" : isCompleted ? "text-gray-500" : "text-gray-700"}`}>
                                {p.block.title || `Page ${pageIdx + 1}`}
                              </div>
                              <div className="text-[10px] text-gray-400 capitalize">{p.block.type.replace(/_/g, " ")}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="px-4 py-8 text-center text-gray-400 text-sm">No lessons available</div>
            )}
          </div>
        </div>
      </div>
    </div>
  ));
}
