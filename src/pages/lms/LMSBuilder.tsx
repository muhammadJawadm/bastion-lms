/*
 * LMSBuilder — Bastion Risk & Safety Group Course Builder
 *
 * Three-panel layout:
 *   LEFT  — Course → Lesson → Pages hierarchy with "Add Page" and "Add Lesson" buttons
 *   CENTER — Active page editor: one page/slide at a time with canvas toolbar
 *   RIGHT  — Page / Lesson / Course settings panel
 *
 * Key improvements (Session 14):
 *   1. Rich text blocks use true placeholder text (no fake default content)
 *   2. Builder is page-based: each lesson has pages; user builds one page at a time
 *   3. Left sidebar shows Course → Lesson → Pages hierarchy with clear Add Page / Add Lesson buttons
 *   4. Canvas slide has a real toolbar above it for adding text, images, video
 *   5. Sidebar scroll fixed so all pages are always accessible
 *   6. "Preview as Learner" button shows course without editing tools
 *   7. Publish flow: shows published state confirmation, allows returning to edit
 *   8. Quiz answer options use placeholder text (not real "Option A" text)
 *   9. OSHA reference field is optional and collapsible
 *  10. Text blocks have improved contrast and Bastion branding
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams } from "wouter";
import { toast } from "sonner";
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext, sortableKeyboardCoordinates, arrayMove,
  horizontalListSortingStrategy, useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowLeft, BookOpen, ChevronDown, ChevronRight, FileText,
  GripVertical, Layers, Loader2, Plus, Save, Settings,
  Shield, Trash2, Video, AlertTriangle, CheckSquare, Image,
  Paperclip, Globe, Lock, Archive, Eye, LayoutList, X,
  Type, FilePlus, Layout, CheckCircle2, Edit3,
  Monitor, Smartphone, Search,
  Undo2, Redo2, Copy,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";

import type { DraftBlock, BlockType, BlockData, CanvasSlideData } from "./builder/types";
import { BlockEditorContent, BLOCK_TYPES, getDefaultData } from "./builder/BlockEditor";
import { CoursePreview } from "./builder/CoursePreview";
import { TemplateLibrary } from "./builder/SlideTemplates";
import { createTextElement, createImageElement, createVideoElement } from "./builder/SlideCanvas";
import {
  getCourseById, updateCourseSettings,
  addModule as apiAddModule, updateModule as apiUpdateModule, deleteModule as apiDeleteModule,
  createLesson as apiCreateLesson, updateLesson as apiUpdateLesson, deleteLesson as apiDeleteLesson,
  addBlock as apiAddBlock, updateBlock as apiUpdateBlock, deleteBlock as apiDeleteBlock, reorderBlocks as apiReorderBlocks,
  ApiError,
  type Course, type CourseModule, type Lesson,
} from "@/lib/api";

// ─── Types ───────────────────────────────────────────────────────────────────

/** Local view of a module/lesson with a plain `.id` mirroring the API's `_id` — keeps the rest of this file's `.id`-based logic unchanged. */
type UiModule = CourseModule & { id: string };
interface UiLesson extends Lesson {
  id: string;
}

interface ActiveLesson extends UiLesson {
  isDirty?: boolean;
}

// ─── Status badge ─────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; className: string }> = {
    draft: { label: "Draft", className: "bg-gray-100 text-gray-600" },
    published: { label: "Published", className: "bg-green-100 text-green-700" },
    archived: { label: "Archived", className: "bg-amber-100 text-amber-700" },
  };
  const s = map[status] ?? map.draft;
  return (
    <span className={cn("text-[10px] font-display font-bold px-2 py-0.5 rounded-full uppercase tracking-widest", s.className)}>
      {s.label}
    </span>
  );
}

// ─── Block type picker ────────────────────────────────────────────────────────

/**
 * The seven block types the redesign brief calls out as most common —
 * shown first, unsectioned, before the grouped "More blocks" disclosure.
 */
// Exactly the seven approved content types per the Course Builder requirements report —
// Image, Resource, Acknowledgment, Policy Acknowledgment, Warning, Safety Tip, and the
// standalone Fill in the Blank / Drag & Drop blocks are no longer offered here (their
// renderers/editors stay in the codebase for any existing content, they're just not
// creatable as new blocks any more).
const MOST_USED_TYPES: BlockType[] = ["text", "video", "pdf", "assignment", "checklist", "quiz_question", "signature"];

/**
 * BlockPicker — full-screen overlay panel for adding a new content block.
 * Neutral cards throughout; Royal Blue applies only on hover/focus/selection.
 * Search filters across all block types; "Most Used" surfaces the seven most
 * common blocks up front, with the remainder grouped under a collapsible
 * "More blocks" disclosure that auto-expands while searching.
 */
function BlockPicker({ onAdd, onClose }: { onAdd: (type: BlockType) => void; onClose: () => void }) {
  const [search, setSearch] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);

  // No "More blocks" groups any more — the picker now offers exactly the seven
  // approved content types (all shown in "Most Used" below), per the Course
  // Builder requirements report. Non-approved types (image, resource,
  // acknowledgment, policy_ack, warning, safety_tip, quiz_fitb, quiz_dragdrop)
  // keep their renderers/editors for existing content but are no longer offered.
  const groups: { label: string; icon: React.ElementType; types: BlockType[] }[] = [];

  const q = search.trim().toLowerCase();
  const matches = (type: BlockType): boolean => {
    if (!q) return true;
    const meta = BLOCK_TYPES.find(b => b.type === type);
    return !!meta && (meta.label.toLowerCase().includes(q) || meta.description.toLowerCase().includes(q));
  };

  const mostUsedTypes = MOST_USED_TYPES.filter(matches);
  const moreGroups = groups
    .map(g => ({ ...g, types: g.types.filter(t => !MOST_USED_TYPES.includes(t) && matches(t)) }))
    .filter(g => g.types.length > 0);
  const showMore = moreOpen || q.length > 0;
  const noResults = q.length > 0 && mostUsedTypes.length === 0 && moreGroups.length === 0;

  const renderCard = (type: BlockType) => {
    const meta = BLOCK_TYPES.find(b => b.type === type)!;
    return (
      <button
        key={type}
        onClick={() => { onAdd(type); onClose(); }}
        className="flex flex-col items-start gap-1.5 p-3 rounded-lg border border-gray-200 bg-white text-left transition-colors hover:border-[#0047AB] hover:bg-[#0047AB]/5 focus-visible:border-[#0047AB] focus-visible:bg-[#0047AB]/5 focus:outline-none"
      >
        <span className="text-gray-500">{meta.icon}</span>
        <div>
          <p className="text-xs font-display font-bold text-[#0F1C2E] leading-tight">{meta.label}</p>
          <p className="text-[10px] font-body text-gray-400 mt-0.5 leading-snug line-clamp-2">{meta.description}</p>
        </div>
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "rgba(15,28,46,0.7)", backdropFilter: "blur(4px)" }}>
      <div className="flex-1" onClick={onClose} />
      <div className="bg-white rounded-t-2xl shadow-2xl max-h-[80vh] flex flex-col">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100 shrink-0">
          <button
            onClick={onClose}
            className="flex items-center gap-1.5 text-sm font-display font-bold text-[#0047AB] hover:text-[#1565C0] transition-colors"
          >
            <ArrowLeft size={16} />
            <span>Back</span>
          </button>
          <div className="w-px h-5 bg-gray-200" />
          <h2 className="font-display font-bold text-[#0F1C2E] text-base">Add Content to Page</h2>
          <button onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-600 transition-colors">
            <X size={18} />
          </button>
        </div>

        {/* Search */}
        <div className="px-5 py-3 border-b border-gray-100 shrink-0">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search block types — image, quiz, signature..."
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-gray-200 text-sm font-body focus:outline-none focus:border-[#0047AB] focus:ring-1 focus:ring-[#0047AB]/20"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* ── Blank / Custom Page ── */}
          {!q && (
            <button
              onClick={() => { onAdd("text"); onClose(); }}
              className="w-full flex items-center gap-3 p-3.5 rounded-xl border-2 border-dashed border-gray-300 hover:border-[#0047AB] hover:bg-[#0047AB]/5 text-left transition-all group"
            >
              <div className="w-9 h-9 rounded-lg bg-gray-100 group-hover:bg-[#0047AB]/10 flex items-center justify-center shrink-0 transition-colors">
                <FilePlus size={18} className="text-gray-400 group-hover:text-[#0047AB]" />
              </div>
              <div>
                <p className="text-sm font-display font-bold text-[#0F1C2E] group-hover:text-[#0047AB] transition-colors">Blank Page</p>
                <p className="text-[11px] font-body text-gray-400 mt-0.5">Start empty — add text, images, video, or quiz content as needed</p>
              </div>
            </button>
          )}

          {/* ── Most Used ── */}
          {mostUsedTypes.length > 0 && (
            <div>
              <p className="text-xs font-display font-bold text-gray-400 uppercase tracking-widest mb-2.5">Most Used</p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {mostUsedTypes.map(renderCard)}
              </div>
            </div>
          )}

          {/* ── More blocks (grouped, collapsible) ── */}
          {moreGroups.length > 0 && (
            <div>
              {!q && (
                <button
                  onClick={() => setMoreOpen(o => !o)}
                  className="flex items-center gap-1.5 text-xs font-display font-bold text-gray-400 uppercase tracking-widest mb-2.5 hover:text-[#0047AB] transition-colors"
                >
                  <ChevronRight size={12} className={cn("transition-transform", moreOpen && "rotate-90")} />
                  More Blocks
                </button>
              )}
              {showMore && (
                <div className="space-y-5">
                  {moreGroups.map(group => {
                    const GroupIcon = group.icon;
                    return (
                      <div key={group.label}>
                        <p className="text-[11px] font-display font-bold text-gray-400 uppercase tracking-widest mb-2 flex items-center gap-1.5">
                          <GroupIcon size={12} />
                          {group.label}
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {group.types.map(renderCard)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {noResults && (
            <p className="text-sm text-gray-400 text-center py-8">No block types match "{search}".</p>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Canvas Toolbar ───────────────────────────────────────────────────────────

/**
 * CanvasToolbar — toolbar shown above a canvas_slide block.
 * Provides buttons to add text, image, video, and shape elements to the canvas.
 */
function CanvasToolbar({ onAddElement }: {
  onAddElement: (type: "text" | "image" | "video" | "shape") => void;
}) {
  return (
    <div className="flex items-center gap-1.5 px-3 py-2 bg-[#0F1C2E] border-b border-white/10 rounded-t-lg">
      <span className="text-[10px] font-display font-bold text-white/50 uppercase tracking-widest mr-2">Canvas</span>
      <button
        onClick={() => onAddElement("text")}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-[#0047AB] text-white text-xs font-display font-bold transition-colors"
        title="Add text element"
      >
        <Type size={12} />
        <span>Text</span>
      </button>
      <button
        onClick={() => onAddElement("image")}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-[#0047AB] text-white text-xs font-display font-bold transition-colors"
        title="Add image element"
      >
        <Image size={12} />
        <span>Image</span>
      </button>
      <button
        onClick={() => onAddElement("video")}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-[#0047AB] text-white text-xs font-display font-bold transition-colors"
        title="Add video element"
      >
        <Video size={12} />
        <span>Video</span>
      </button>
      <span className="text-white/20 text-xs ml-1">|</span>
      <span className="text-white/40 text-[10px] font-body ml-1">Click an element on the canvas to select and edit it</span>
    </div>
  );
}

// ─── Published confirmation banner ───────────────────────────────────────────

/**
 * PublishedBanner — shown when a course has been published.
 * Confirms the course is live and provides options to preview or return to editing.
 */
function PublishedBanner({ courseTitle, onEdit, onPreview }: {
  courseTitle: string;
  onEdit: () => void;
  onPreview: () => void;
}) {
  return (
    <div className="flex-1 flex items-center justify-center bg-[#F4F6F8]">
      <div className="text-center max-w-md px-6">
        {/* Success icon */}
        <div className="w-20 h-20 rounded-full bg-green-100 flex items-center justify-center mx-auto mb-5">
          <CheckCircle2 size={40} className="text-green-600" />
        </div>
        <h2 className="font-display font-extrabold text-[#0F1C2E] text-2xl mb-2">Course Published!</h2>
        <p className="text-gray-500 font-body text-sm leading-relaxed mb-6">
          <strong className="text-[#0F1C2E]">{courseTitle}</strong> is now live and available to learners who are assigned to it.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Button
            className="bg-[#0047AB] hover:bg-[#1565C0] text-white font-display font-bold text-xs tracking-widest uppercase"
            onClick={onPreview}
          >
            <Eye size={14} className="mr-1.5" />Preview as Learner
          </Button>
          <Button
            variant="outline"
            className="border-[#0047AB] text-[#0047AB] hover:bg-blue-50 font-display font-bold text-xs tracking-widest uppercase"
            onClick={onEdit}
          >
            <Edit3 size={14} className="mr-1.5" />Continue Editing
          </Button>
        </div>
        <p className="text-gray-400 text-xs font-body mt-4">
          You can always return to edit mode and republish after making changes.
        </p>
      </div>
    </div>
  );
}

// ─── Page row in sidebar ──────────────────────────────────────────────────────

/**
 * PageRow — represents a single page/block in the left sidebar under a lesson.
 */
function PageRow({
  block, pageNumber, isActive, onClick, onDelete,
}: {
  block: DraftBlock;
  pageNumber: number;
  isActive: boolean;
  onClick: () => void;
  onDelete: () => void;
}) {
  const typeLabel = block.type === "canvas_slide" ? "Canvas" :
    block.type === "text" ? "Text" :
    block.type === "video" ? "Video" :
    block.type === "quiz_question" ? "Quiz" :
    block.type === "quiz_fitb" ? "FITB" :
    block.type === "quiz_dragdrop" ? "Drag" :
    block.type === "image" ? "Image" :
    block.type === "pdf" ? "PDF" :
    block.type === "checklist" ? "Check" :
    block.type === "assignment" ? "Assign" :
    "Page";

  return (
    <div
      className={cn(
        "flex items-center gap-2 pl-8 pr-3 py-1.5 cursor-pointer group transition-colors text-xs",
        isActive
          ? "bg-[#0047AB]/15 border-r-2 border-[#0047AB]"
          : "hover:bg-gray-50"
      )}
      onClick={onClick}
    >
      <Layout size={10} className={cn("shrink-0", isActive ? "text-[#0047AB]" : "text-gray-300")} />
      <span className={cn("flex-1 font-body truncate", isActive ? "text-[#0047AB] font-semibold" : "text-gray-500")}>
        Page {pageNumber}
        <span className="ml-1 text-[9px] opacity-60 uppercase">{typeLabel}</span>
      </span>
      <button
        onClick={(e) => { e.stopPropagation(); if (window.confirm("Delete this page?")) onDelete(); }}
        className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-600 transition-all shrink-0"
      >
        <Trash2 size={10} />
      </button>
    </div>
  );
}

// ─── Lesson row ───────────────────────────────────────────────────────────────

function LessonRow({
  lesson, isActive, isExpanded, onClick, onDelete, onToggle, pageCount,
}: {
  lesson: UiLesson;
  isActive: boolean;
  isExpanded: boolean;
  onClick: () => void;
  onDelete: () => void;
  onToggle: () => void;
  pageCount: number;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 px-3 py-2 cursor-pointer group transition-colors",
        isActive ? "bg-[#0047AB]/10" : "hover:bg-gray-50"
      )}
    >
      <button onClick={onToggle} className="shrink-0 text-gray-400 hover:text-gray-600">
        {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      <span className={cn("shrink-0", isActive ? "text-[#0047AB]" : "text-gray-400")}>
        <BookOpen size={13} />
      </span>
      <span
        className={cn("flex-1 text-xs font-body truncate", isActive ? "text-[#0047AB] font-semibold" : "text-gray-700")}
        onClick={onClick}
      >
        {lesson.title}
      </span>
      <span className="text-[9px] text-gray-400 font-body shrink-0">{pageCount}p</span>
      <button
        onClick={(e) => { e.stopPropagation(); if (window.confirm(`Delete "${lesson.title}"?`)) onDelete(); }}
        className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-600 transition-all shrink-0"
      >
        <Trash2 size={11} />
      </button>
    </div>
  );
}

// ─── Lesson settings panel ────────────────────────────────────────────────────

function LessonSettingsPanel({
  lesson, title, required,
  onTitleChange, onRequiredChange,
  onDelete, onSave, isSaving,
}: {
  lesson: ActiveLesson;
  title: string;
  required: boolean;
  onTitleChange: (v: string) => void;
  onRequiredChange: (v: boolean) => void;
  onDelete: () => void;
  onSave: () => void;
  isSaving: boolean;
}) {
  return (
    <div className="p-4 space-y-5">
      <div className="space-y-1.5">
        <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Lesson Title</Label>
        <Input value={title} onChange={(e) => onTitleChange(e.target.value)} className="font-body text-sm" />
      </div>
      <div className="flex items-center justify-between">
        <div>
          <p className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Required</p>
          <p className="text-gray-400 text-xs font-body mt-0.5">Must complete to progress</p>
        </div>
        <Switch checked={required} onCheckedChange={onRequiredChange} />
      </div>
      <Separator />
      <Button className="w-full bg-[#0047AB] hover:bg-[#1565C0] text-white font-display font-bold text-xs tracking-widest uppercase" onClick={onSave} disabled={isSaving}>
        {isSaving ? <Loader2 size={12} className="animate-spin mr-1" /> : <Save size={12} className="mr-1" />}
        Save Lesson
      </Button>
      <Button variant="outline" className="w-full text-red-500 hover:text-red-700 hover:bg-red-50 border-red-200 font-display font-bold text-xs tracking-widest uppercase" onClick={onDelete}>
        <Trash2 size={12} className="mr-1" />Delete Lesson
      </Button>
    </div>
  );
}

// ─── Course settings panel ────────────────────────────────────────────────────

function CourseSettingsPanel({
  title, description, category, passScore, issuesCertificate, certificateTitle, duration, status,
  onTitleChange, onDescChange, onCategoryChange, onPassScoreChange, onIssuesCertChange, onCertificateTitleChange,
  onDurationChange, onStatusChange, onSave, isSaving, totalLessons, totalMinutes,
}: {
  title: string; description: string; category: string; passScore: number; issuesCertificate: boolean; certificateTitle: string;
  duration: number; status: "draft" | "published" | "archived";
  onTitleChange: (v: string) => void; onDescChange: (v: string) => void; onCategoryChange: (v: string) => void;
  onPassScoreChange: (v: number) => void; onIssuesCertChange: (v: boolean) => void;
  onCertificateTitleChange: (v: string) => void;
  onDurationChange: (v: number) => void; onStatusChange: (v: "draft" | "published" | "archived") => void;
  onSave: () => void; isSaving: boolean; totalLessons: number; totalMinutes: number;
}) {
  return (
    <div className="p-4 space-y-5">
      <div className="grid grid-cols-2 gap-2">
        <div className="bg-[#0047AB]/5 rounded-lg p-3 text-center">
          <div className="font-display font-extrabold text-[#0047AB] text-xl">{totalLessons}</div>
          <div className="text-gray-500 text-[10px] font-body mt-0.5">Lessons</div>
        </div>
        <div className="bg-[#0047AB]/5 rounded-lg p-3 text-center">
          <div className="font-display font-extrabold text-[#0047AB] text-xl">{totalMinutes}</div>
          <div className="text-gray-500 text-[10px] font-body mt-0.5">Minutes</div>
        </div>
      </div>
      <Separator />
      <div className="space-y-1.5">
        <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Title</Label>
        <Input value={title} onChange={(e) => onTitleChange(e.target.value)} className="font-body text-sm" />
      </div>
      <div className="space-y-1.5">
        <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Description</Label>
        <Textarea value={description} onChange={(e) => onDescChange(e.target.value)} rows={3} className="font-body text-sm resize-none" />
      </div>
      <div className="space-y-1.5">
        <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Category</Label>
        <Input
          value={category}
          onChange={(e) => onCategoryChange(e.target.value)}
          placeholder="e.g. Safety, Compliance, Onboarding"
          className="font-body text-sm"
        />
      </div>
      <div className="space-y-1.5">
        <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Status</Label>
        <Select value={status} onValueChange={(v) => onStatusChange(v as "draft" | "published" | "archived")}>
          <SelectTrigger className="font-body text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="draft"><span className="flex items-center gap-2"><Lock size={12} />Draft</span></SelectItem>
            <SelectItem value="published"><span className="flex items-center gap-2"><Globe size={12} />Published</span></SelectItem>
            <SelectItem value="archived"><span className="flex items-center gap-2"><Archive size={12} />Archived</span></SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Pass Score (%)</Label>
        <Input type="number" min={0} max={100} value={passScore} onChange={(e) => onPassScoreChange(Number(e.target.value))} className="font-body text-sm" />
      </div>
      <div className="space-y-1.5">
        <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Duration (min)</Label>
        <Input type="number" min={1} value={duration} onChange={(e) => onDurationChange(Number(e.target.value))} className="font-body text-sm" />
      </div>
      <div className="flex items-center justify-between">
        <div>
          <p className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Issue Certificate</p>
          <p className="text-gray-400 text-xs font-body mt-0.5">On course completion</p>
        </div>
        <Switch checked={issuesCertificate} onCheckedChange={onIssuesCertChange} />
      </div>
      {issuesCertificate && (
        <div className="space-y-1.5">
          <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Certificate Title</Label>
          <Input
            value={certificateTitle}
            onChange={(e) => onCertificateTitleChange(e.target.value)}
            placeholder="e.g. OSHA 10-Hour Construction Safety"
            className="font-body text-sm"
          />
          <p className="text-gray-400 text-[11px] font-body">What prints on the employee's certificate — can differ from the internal course title.</p>
        </div>
      )}
      <Separator />
      <Button className="w-full bg-[#0047AB] hover:bg-[#1565C0] text-white font-display font-bold text-xs tracking-widest uppercase" onClick={onSave} disabled={isSaving}>
        {isSaving ? <Loader2 size={12} className="animate-spin mr-1" /> : <Save size={12} className="mr-1" />}
        Save Settings
      </Button>
    </div>
  );
}

// ─── Sortable page tab (center canvas page-navigation bar) ───────────────────

/**
 * SortablePageTab — one "Page N" tab in the center canvas's page-navigation
 * bar. Draggable via dnd-kit (mouse via the grip handle, keyboard via Tab +
 * Space to pick up, then arrow keys to move — dnd-kit's KeyboardSensor).
 */
function SortablePageTab({
  block, index, isActive, onSelect, onDuplicate, onDelete,
}: {
  block: DraftBlock;
  index: number;
  isActive: boolean;
  onSelect: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "shrink-0 flex items-center rounded-md border text-xs font-display font-bold transition-colors",
        isActive
          ? "bg-[#0047AB] border-[#0047AB] text-white"
          : "bg-white border-gray-200 text-gray-500 hover:border-[#0047AB] hover:text-[#0047AB]"
      )}
    >
      {/* Drag handle — mouse and keyboard (dnd-kit KeyboardSensor) */}
      <button
        {...attributes}
        {...listeners}
        title="Drag to reorder"
        className="pl-2 pr-0.5 py-1.5 cursor-grab active:cursor-grabbing touch-none opacity-60 hover:opacity-100"
      >
        <GripVertical size={11} />
      </button>
      {/* Page label button */}
      <button onClick={onSelect} className="px-1.5 py-1.5">
        Page {index + 1}
      </button>
      {/* Duplicate / delete — only visible when this page is active */}
      {isActive && (
        <>
          <button
            onClick={(e) => { e.stopPropagation(); onDuplicate(); }}
            title="Duplicate this page"
            className="p-1 text-white/70 hover:text-white transition-colors"
          >
            <Copy size={11} />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            title="Delete this page"
            className="pr-2 pl-0.5 py-1.5 text-white/70 hover:text-red-300 transition-colors"
          >
            <X size={11} />
          </button>
        </>
      )}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function LMSBuilder() {
  const params = useParams<{ courseId?: string }>();
  const courseId = params.courseId ?? "";
  const [, navigate] = useLocation();

  // The sidebar "Course Builder" nav item links here with no course ID
  // (a builder needs a specific course) — nothing to fall back to without a
  // list call here, so just send the admin to pick one.
  useEffect(() => {
    if (!params.courseId) navigate("/lms/courses", { replace: true });
  }, [params.courseId, navigate]);

  // ── Data — one call returns the course plus every lesson and every page/
  // block inside each lesson (per the backend's GET /courses/:id). ──
  const [course, setCourse] = useState<Course | null>(null);
  const [loadingCourse, setLoadingCourse] = useState(true);

  const loadCourse = useCallback(async () => {
    if (!courseId) {
      setLoadingCourse(false);
      return;
    }
    try {
      const res = await getCourseById(courseId);
      setCourse(res.data);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Couldn't load this course.");
      setCourse(null);
    } finally {
      setLoadingCourse(false);
    }
  }, [courseId]);

  useEffect(() => {
    loadCourse();
  }, [loadCourse]);

  const allLessons: UiLesson[] = useMemo(
    () => (course?.lessons ?? []).map((l) => ({ ...l, id: l._id })),
    [course]
  );
  const modules: UiModule[] = useMemo(
    () => (course?.modules ?? []).map((m) => ({ ...m, id: m._id })),
    [course]
  );

  // ── Active lesson + active page (block) ──
  const [activeLesson, setActiveLesson] = useState<ActiveLesson | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);

  // ── Sidebar expansion state ──
  const [expandedLessons, setExpandedLessons] = useState<Set<string>>(new Set());
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set());

  // ── Dialog state ──
  const [showAddModule, setShowAddModule] = useState(false);
  const [newModuleTitle, setNewModuleTitle] = useState("");
  const [showAddLesson, setShowAddLesson] = useState<{ moduleId: string | null } | null>(null);
  const [newLessonTitle, setNewLessonTitle] = useState("");

  // ── UI state ──
  const [isSaving, setIsSaving] = useState(false);
  const [rightPanel, setRightPanel] = useState<"page" | "lesson" | "course">("lesson");
  const [showPreview, setShowPreview] = useState(false);
  const [showBlockPicker, setShowBlockPicker] = useState(false);
  const [showTemplateLibrary, setShowTemplateLibrary] = useState(false);
  /** When true, show the published confirmation screen instead of the editor */
  const [showPublishedScreen, setShowPublishedScreen] = useState(false);
  /** Device preview mode for the center canvas: desktop or mobile */
  const [previewDevice, setPreviewDevice] = useState<"desktop" | "mobile">("desktop");

  // ── Block canvas state ──
  const [blocks, setBlocks] = useState<DraftBlock[]>([]);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [blocksDirty, setBlocksDirty] = useState(false);

  // ── Autosave status ("idle" | "saving" | "saved") ──
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");

  // ── Undo/redo history for the active lesson's pages ──
  const [blockHistory, setBlockHistory] = useState<{ stack: DraftBlock[][]; index: number }>({ stack: [], index: -1 });
  /** Set right before an undo/redo replaces `blocks`, so the history-commit effect skips re-recording it. */
  const isApplyingHistoryRef = useRef(false);

  // ── Course edit state ──
  const [courseTitle, setCourseTitle] = useState("");
  const [courseDesc, setCourseDesc] = useState("");
  const [courseCategory, setCourseCategory] = useState("");
  const [coursePassScore, setCoursePassScore] = useState(80);
  const [courseIssuesCert, setCourseIssuesCert] = useState(true);
  const [courseCertTitle, setCourseCertTitle] = useState("");
  const [courseDuration, setCourseDuration] = useState(30);
  const [courseStatus, setCourseStatus] = useState<"draft" | "published" | "archived">("draft");

  // ── Lesson edit state ──
  const [lessonTitle, setLessonTitle] = useState("");
  const [lessonRequired, setLessonRequired] = useState(true);

  // ── Load pages for the active lesson — already nested in the course payload. ──
  useEffect(() => {
    if (activeLesson !== null) {
      const blocksData = activeLesson.blocks ?? [];
      const draftBlocks: DraftBlock[] = blocksData.map(b => ({
        id: b._id,
        dbId: b._id,
        lessonId: activeLesson.id,
        type: b.type as BlockType,
        data: (b.data ?? {}) as BlockData,
        sortOrder: b.sortOrder ?? 0,
      })).sort((a, b) => a.sortOrder - b.sortOrder);
      setBlocks(draftBlocks);
      setBlocksDirty(false);
      // Reset undo/redo history for the newly loaded lesson.
      isApplyingHistoryRef.current = true;
      setBlockHistory({ stack: [draftBlocks], index: 0 });
      // Auto-select first page when lesson loads
      if (draftBlocks.length > 0 && !activeBlockId) {
        setActiveBlockId(draftBlocks[0].id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLesson?.id]);

  // ── Debounced undo/redo history commit ──
  // Watches `blocks` and, ~500ms after edits settle, checkpoints a snapshot.
  // Skipped when the change came from undo/redo itself (isApplyingHistoryRef)
  // so navigating history doesn't truncate the redo stack.
  useEffect(() => {
    if (isApplyingHistoryRef.current) {
      isApplyingHistoryRef.current = false;
      return;
    }
    if (!activeLesson) return;
    const t = setTimeout(() => {
      setBlockHistory(prev => {
        const trimmed = prev.stack.slice(0, prev.index + 1);
        const nextStack = [...trimmed, blocks];
        const capped = nextStack.length > 50 ? nextStack.slice(nextStack.length - 50) : nextStack;
        return { stack: capped, index: capped.length - 1 };
      });
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks]);

  const handleUndo = useCallback(() => {
    if (blockHistory.index <= 0) return;
    const newIndex = blockHistory.index - 1;
    isApplyingHistoryRef.current = true;
    setBlocks(blockHistory.stack[newIndex]);
    setBlocksDirty(true);
    setBlockHistory(prev => ({ ...prev, index: newIndex }));
  }, [blockHistory]);

  const handleRedo = useCallback(() => {
    if (blockHistory.index >= blockHistory.stack.length - 1) return;
    const newIndex = blockHistory.index + 1;
    isApplyingHistoryRef.current = true;
    setBlocks(blockHistory.stack[newIndex]);
    setBlocksDirty(true);
    setBlockHistory(prev => ({ ...prev, index: newIndex }));
  }, [blockHistory]);

  // ── Keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y redo.
  // Ignored while focus is in a text field / contenteditable so native and
  // Tiptap's own in-editor undo (character-level) still work as expected —
  // this shortcut is for page-level structural changes only.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isEditable = !!target && (
        target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable
      );
      if (isEditable) return;
      const isMod = e.ctrlKey || e.metaKey;
      if (!isMod) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        e.preventDefault();
        handleRedo();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleUndo, handleRedo]);

  // ── DnD sensors ──
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleBlockDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setBlocks(prev => {
      const oldIdx = prev.findIndex(b => b.id === active.id);
      const newIdx = prev.findIndex(b => b.id === over.id);
      return arrayMove(prev, oldIdx, newIdx).map((b, i) => ({ ...b, sortOrder: i }));
    });
    setBlocksDirty(true);
  }, []);

  // ── Block mutations ──
  const createBlock = {
    mutateAsync: async (input: { lessonId: string; type: string; data: unknown }) =>
      (await apiAddBlock(input.lessonId, { type: input.type, data: input.data })).data,
  };
  const updateBlock = {
    mutateAsync: async (input: { lessonId: string; id: string; data: unknown }) =>
      (await apiUpdateBlock(input.lessonId, input.id, { data: input.data })).data,
  };
  const deleteBlock = {
    mutateAsync: async (input: { lessonId: string; id: string }) => apiDeleteBlock(input.lessonId, input.id),
  };
  const reorderBlocksMutation = {
    mutateAsync: async (input: { lessonId: string; orderedIds: string[] }) => apiReorderBlocks(input.lessonId, input.orderedIds),
  };

  /** Add a new page (block) to the current lesson */
  const addBlock = useCallback(async (type: BlockType) => {
    if (!activeLesson) return;
    const defaultData = getDefaultData(type);
    try {
      const result = await createBlock.mutateAsync({
        lessonId: activeLesson.id,
        type,
        data: defaultData,
      });
      const newBlock: DraftBlock = {
        id: result._id,
        dbId: result._id,
        lessonId: activeLesson.id,
        type,
        data: defaultData,
        sortOrder: blocks.length,
      };
      setBlocks(prev => [...prev, newBlock]);
      setActiveBlockId(result._id);
      setSelectedBlockId(result._id);
      toast.success("Page added");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to add page");
    }
  }, [activeLesson, blocks.length, createBlock]);

  const updateBlockData = useCallback((blockId: string, data: BlockData) => {
    setBlocks(prev => prev.map(b => b.id === blockId ? { ...b, data, isDirty: true } : b));
    setBlocksDirty(true);
  }, []);

  const removeBlock = useCallback(async (blockId: string) => {
    const block = blocks.find(b => b.id === blockId);
    if (!block?.dbId) return;
    try {
      await deleteBlock.mutateAsync({ lessonId: block.lessonId, id: block.dbId });
      setBlocks(prev => {
        const remaining = prev.filter(b => b.id !== blockId);
        // Auto-select adjacent page after deletion
        if (activeBlockId === blockId && remaining.length > 0) {
          const deletedIdx = prev.findIndex(b => b.id === blockId);
          const nextIdx = Math.min(deletedIdx, remaining.length - 1);
          setActiveBlockId(remaining[nextIdx].id);
        } else if (remaining.length === 0) {
          setActiveBlockId(null);
        }
        return remaining;
      });
      if (selectedBlockId === blockId) setSelectedBlockId(null);
      toast.success("Page removed");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to remove page");
    }
  }, [blocks, deleteBlock, selectedBlockId, activeBlockId]);

  /** Duplicate a page, inserting the copy immediately after the original. */
  const duplicateBlock = useCallback(async (blockId: string) => {
    if (!activeLesson) return;
    const source = blocks.find(b => b.id === blockId);
    if (!source) return;
    try {
      const result = await createBlock.mutateAsync({
        lessonId: activeLesson.id,
        type: source.type,
        data: source.data,
      });
      const newBlock: DraftBlock = {
        id: result._id,
        dbId: result._id,
        lessonId: activeLesson.id,
        type: source.type,
        data: source.data,
        sortOrder: blocks.length,
      };
      setBlocks(prev => {
        const idx = prev.findIndex(b => b.id === blockId);
        const next = [...prev];
        next.splice(idx + 1, 0, newBlock);
        return next.map((b, i) => ({ ...b, sortOrder: i }));
      });
      setActiveBlockId(newBlock.id);
      setSelectedBlockId(newBlock.id);
      setBlocksDirty(true);
      toast.success("Page duplicated");
    } catch {
      toast.error("Failed to duplicate page");
    }
  }, [activeLesson, blocks, createBlock]);

  /** Add an element to the active canvas_slide block */
  const addCanvasElement = useCallback((elementType: "text" | "image" | "video" | "shape") => {
    if (!activeBlockId) return;
    const block = blocks.find(b => b.id === activeBlockId);
    if (!block || block.type !== "canvas_slide") return;

    const canvasData = block.data as CanvasSlideData;
    let newElement;
    switch (elementType) {
      case "text":
        newElement = createTextElement({ x: 10, y: 10, w: 80, h: 20 });
        break;
      case "image":
        newElement = createImageElement({ x: 20, y: 20, w: 60, h: 50 });
        break;
      case "video":
        newElement = createVideoElement({ x: 10, y: 10, w: 80, h: 70 });
        break;
      default:
        return;
    }

    const updatedData: CanvasSlideData = {
      ...canvasData,
      elements: [...canvasData.elements, newElement],
    };
    updateBlockData(activeBlockId, updatedData as BlockData);
  }, [activeBlockId, blocks, updateBlockData]);

  /** Unsaved course settings: a reload (adding a lesson, etc.) must not overwrite them. */
  const settingsDirtyRef = useRef(false);
  const editSetting = <T,>(set: (value: T) => void) => (value: T) => {
    settingsDirtyRef.current = true;
    set(value);
  };

  useEffect(() => {
    if (course && !settingsDirtyRef.current) {
      setCourseTitle(course.title);
      setCourseDesc(course.description ?? "");
      setCourseCategory(course.category ?? "");
      setCoursePassScore(course.passScore ?? 80);
      setCourseIssuesCert(course.issuesCertificate ?? true);
      setCourseCertTitle(course.certificateTitle ?? course.title);
      setCourseDuration(course.durationMinutes ?? 30);
      setCourseStatus(course.status);
    }
  }, [course]);

  useEffect(() => {
    if (activeLesson) {
      setLessonTitle(activeLesson.title);
      setLessonRequired(activeLesson.isRequired ?? true);
      setSelectedBlockId(null);
      // Block loading/reset for the new lesson is handled by the
      // page-loading effect above (keyed on the same dependency).
    }
  }, [activeLesson?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Course / module / lesson mutations ──
  const updateCourse = {
    mutateAsync: async (input: { id: string } & Partial<Course>) => {
      const { id, title, description, category, status, durationMinutes, passScore, issuesCertificate, certificateTitle } = input;
      await updateCourseSettings({ courseId: id, title, description, category, status, durationMinutes, passScore, issuesCertificate, certificateTitle });
      settingsDirtyRef.current = false;
      toast.success("Course settings saved");
      await loadCourse();
    },
  };

  const [isCreatingModule, setIsCreatingModule] = useState(false);
  const createModule = {
    mutate: (input: { courseId: string; title: string }) => {
      setIsCreatingModule(true);
      (async () => {
        try {
          await apiAddModule(input.courseId, { title: input.title });
          await loadCourse();
          setShowAddModule(false);
          setNewModuleTitle("");
          toast.success("Module added");
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : "Failed to add module");
        } finally {
          setIsCreatingModule(false);
        }
      })();
    },
    isPending: isCreatingModule,
  };

  const deleteModule = {
    mutate: (input: { id: string }) => {
      (async () => {
        try {
          await apiDeleteModule(input.id);
          await loadCourse();
          toast.success("Module deleted");
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : "Failed to delete module");
        }
      })();
    },
  };

  const [isCreatingLesson, setIsCreatingLesson] = useState(false);
  const createLesson = {
    // The backend auto-seeds a first page/block on lesson creation — no
    // manual seed block needed here.
    mutate: (input: { courseId: string; moduleId?: string | null; title: string }) => {
      setIsCreatingLesson(true);
      (async () => {
        try {
          const res = await apiCreateLesson(input.courseId, { title: input.title });
          let created = res.data;
          if (input.moduleId) {
            created = (await apiUpdateLesson(created._id, { moduleId: input.moduleId })).data;
          }
          await loadCourse();
          setShowAddLesson(null);
          await leaveLesson(() => setActiveLesson({ ...created, id: created._id }));
          setExpandedLessons(prev => { const n = new Set(Array.from(prev)); n.add(created._id); return n; });
          setNewLessonTitle("");
          toast.success("Lesson created");
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : "Failed to create lesson");
        } finally {
          setIsCreatingLesson(false);
        }
      })();
    },
    isPending: isCreatingLesson,
  };

  const updateLesson = {
    // No toast here — this backs both the manual Save button and autosave,
    // which fires on every settled edit. Feedback is the Saving/Saved
    // indicator in the lesson header instead of a toast per keystroke pause.
    mutateAsync: async (input: { id: string } & Partial<Lesson>) => {
      const { id, ...patch } = input;
      await apiUpdateLesson(id, patch);
    },
  };

  const deleteLesson = {
    mutate: (input: { id: string }) => {
      (async () => {
        try {
          await apiDeleteLesson(input.id);
          await loadCourse();
          setActiveLesson(null);
          setBlocks([]);
          setActiveBlockId(null);
          toast.success("Lesson deleted");
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : "Failed to delete lesson");
        }
      })();
    },
  };

  // ── Derived data ──
  // Lessons have no sortOrder field server-side — rendered in the array order
  // the backend already returns (no lesson-reorder endpoint exists either).
  const ungrouped = useMemo(
    () => allLessons.filter((l) => !l.moduleId),
    [allLessons]
  );
  const lessonsByModule = useMemo(() => {
    const map = new Map<string, UiLesson[]>();
    for (const m of modules) {
      map.set(m.id, allLessons.filter((l) => l.moduleId === m.id));
    }
    return map;
  }, [allLessons, modules]);
  const sortedModules = useMemo(() => [...modules].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)), [modules]);
  const totalLessons = allLessons.length;

  /** The currently active page (block) */
  const activeBlock = useMemo(
    () => blocks.find(b => b.id === activeBlockId) ?? null,
    [blocks, activeBlockId]
  );

  /** The latest edits, so a save that finishes late can tell what changed meanwhile. */
  const latestBlocksRef = useRef(blocks);
  latestBlocksRef.current = blocks;
  const latestTitleRef = useRef({ lessonTitle, lessonRequired });
  latestTitleRef.current = { lessonTitle, lessonRequired };
  const saveChainRef = useRef<Promise<boolean>>(Promise.resolve(true));

  // Keep the loaded course in step with the page list (edits, adds, removes,
  // reorders), or reopening a lesson shows, and later re-saves, stale pages.
  useEffect(() => {
    const lessonId = activeLesson?.id;
    if (!lessonId || blocks.some(b => b.lessonId !== lessonId)) return;
    setCourse(prev => prev ? {
      ...prev,
      lessons: (prev.lessons ?? []).map(l => l._id !== lessonId ? l : {
        ...l,
        blocks: blocks.map((b, i) => ({ ...(l.blocks ?? []).find(x => x._id === b.dbId), _id: b.dbId!, type: b.type, data: b.data as never, sortOrder: i })),
      }),
    } : prev);
    // only when the pages change; switching lessons is handled by the loader
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks]);

  const saveLesson = async (): Promise<boolean> => {
    if (!activeLesson) return true;
    const lessonId = activeLesson.id;
    const saved = latestBlocksRef.current;
    if (saved.some(b => b.lessonId !== lessonId)) return true;
    const { lessonTitle: title, lessonRequired: isRequired } = latestTitleRef.current;
    const reordered = blocksDirty;
    setIsSaving(true);
    setSaveStatus("saving");
    try {
      await updateLesson.mutateAsync({ id: lessonId, title, isRequired });

      const dirtyBlocks = saved.filter(b => b.isDirty && b.dbId);
      await Promise.all(dirtyBlocks.map(b =>
        updateBlock.mutateAsync({ lessonId, id: b.dbId!, data: b.data })
      ));

      if (reordered && saved.length > 0) {
        await reorderBlocksMutation.mutateAsync({
          lessonId,
          orderedIds: saved.map(b => b.dbId!).filter(Boolean),
        });
      }

      setCourse(prev => prev ? {
        ...prev,
        lessons: (prev.lessons ?? []).map(l => l._id !== lessonId ? l : { ...l, title, isRequired }),
      } : prev);

      // Only what was actually sent is now clean. Anything typed while the
      // request was running is a new object and stays dirty.
      const changedSince = latestBlocksRef.current !== saved;
      setBlocks(prev => prev.map(b => (saved.includes(b) ? { ...b, isDirty: false } : b)));
      if (!changedSince) setBlocksDirty(false);
      const latest = latestTitleRef.current;
      if (latest.lessonTitle === title && latest.lessonRequired === isRequired) {
        setActiveLesson((prev) => prev && prev.id === lessonId ? { ...prev, isDirty: false } : prev);
      }
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus((s) => (s === "saved" ? "idle" : s)), 2000);
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to save lesson");
      setSaveStatus("idle");
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  // one save at a time, so an older request can never land after a newer one
  const handleSaveLesson = () => {
    saveChainRef.current = saveChainRef.current.then(saveLesson);
    return saveChainRef.current;
  };

  const isDirty = (activeLesson?.isDirty ?? false) || blocksDirty || blocks.some(b => b.isDirty);

  // ── Autosave ──
  // Debounced: any dirty state (block edits, title/required change) triggers
  // a silent save ~1.2s after the last edit. The manual Save button calls
  // the same handleSaveLesson for an explicit, immediate save.
  useEffect(() => {
    if (!activeLesson || !isDirty) return;
    const t = setTimeout(() => { void handleSaveLesson(); }, 1200);
    return () => clearTimeout(t);
    // restarts on every edit, so it fires after typing settles
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDirty, activeLesson, blocks, lessonTitle, lessonRequired]);

  // warn before closing the tab with unsaved work
  useEffect(() => {
    if (!isDirty && !settingsDirtyRef.current) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  });

  /** Save the lesson being left before showing another one. */
  const leaveLesson = async (open: () => void) => {
    if (activeLesson && isDirty && !(await handleSaveLesson())) return;
    open();
  };

  const handleSaveCourse = useCallback(async () => {
    setIsSaving(true);
    try {
      await updateCourse.mutateAsync({
        id: courseId,
        title: courseTitle,
        description: courseDesc,
        category: courseCategory.trim(),
        passScore: coursePassScore,
        issuesCertificate: courseIssuesCert,
        certificateTitle: courseCertTitle,
        durationMinutes: courseDuration,
        status: courseStatus,
      });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to save course settings");
    } finally {
      setIsSaving(false);
    }
  }, [courseId, courseTitle, courseDesc, courseCategory, coursePassScore, courseIssuesCert, courseCertTitle, courseDuration, courseStatus, updateCourse]);

  const handlePublish = useCallback(async () => {
    if (activeLesson && isDirty && !(await handleSaveLesson())) return;
    setIsSaving(true);
    try {
      await updateCourse.mutateAsync({
        id: courseId,
        ...(settingsDirtyRef.current ? {
          title: courseTitle, description: courseDesc, category: courseCategory.trim(), passScore: coursePassScore,
          issuesCertificate: courseIssuesCert, certificateTitle: courseCertTitle, durationMinutes: courseDuration,
        } : {}),
        status: "published",
      });
      setCourseStatus("published");
      setShowPublishedScreen(true); // Show published confirmation screen
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to publish");
    } finally {
      setIsSaving(false);
    }
  }, [courseId, updateCourse, activeLesson, isDirty, handleSaveLesson, courseTitle, courseDesc, courseCategory, coursePassScore, courseIssuesCert, courseCertTitle, courseDuration]);

  const toggleLesson = (id: string) => {
    setExpandedLessons(prev => {
      const n = new Set(Array.from(prev));
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  };

  const toggleModule = (id: string) => {
    setExpandedModules(prev => {
      const n = new Set(Array.from(prev));
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  };

  // ── Loading / error states ──
  if (loadingCourse) {
    return (
      <div className="h-screen flex items-center justify-center bg-[#F4F6F8]">
        <div className="flex flex-col items-center gap-3 text-[#0047AB]">
          <Loader2 size={32} className="animate-spin" />
          <span className="font-display font-semibold text-sm tracking-wide">Loading course builder…</span>
        </div>
      </div>
    );
  }

  if (!course) {
    return (
      <div className="h-screen flex items-center justify-center bg-[#F4F6F8]">
        <div className="text-center">
          <AlertTriangle size={40} className="text-red-500 mx-auto mb-3" />
          <p className="font-display font-bold text-[#0F1C2E] text-lg">Course not found</p>
          <Button variant="outline" className="mt-4" onClick={() => navigate("/lms/courses")}>Back to Courses</Button>
        </div>
      </div>
    );
  }

  // ── Render ──
  return (
    <div className="lms-interface h-screen flex flex-col bg-[#F4F6F8] overflow-hidden">
      {/* ── Top bar ── */}
      <header className="h-14 bg-[#0F1C2E] border-b border-white/10 flex items-center px-4 gap-4 shrink-0">
        <button onClick={() => navigate("/lms/courses")} className="flex items-center gap-1.5 text-blue-200 hover:text-white transition-colors text-sm">
          <ArrowLeft size={16} /><span className="font-body">Courses</span>
        </button>
        <div className="w-px h-5 bg-white/20" />
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-display font-bold text-white text-sm truncate max-w-xs">{course.title}</span>
          <StatusBadge status={courseStatus} />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {isDirty && <span className="text-amber-400 text-xs font-body hidden md:flex items-center gap-1">● Unsaved changes</span>}
          <span className="text-blue-300 text-xs font-body hidden md:block">{totalLessons} lesson{totalLessons !== 1 ? "s" : ""} · {courseDuration} min</span>

          {/* Preview as Learner — always visible */}
          <Button
            size="sm"
            variant="outline"
            className="text-white border-white/30 hover:bg-white/10 font-display font-bold text-xs"
            onClick={() => setShowPreview(true)}
          >
            <Eye size={12} className="mr-1" />Preview as Learner
          </Button>

          {/* Publish / Published state */}
          {courseStatus === "published" ? (
            <div className="flex items-center gap-1.5">
              {/* Green badge: click to view published confirmation screen */}
              <button
                onClick={() => setShowPublishedScreen(true)}
                className="flex items-center gap-1 px-2 py-1 rounded-full bg-green-500/20 text-green-400 text-[10px] font-display font-bold border border-green-400/30 hover:bg-green-500/30 transition-colors"
                title="View published confirmation"
              >
                <CheckCircle2 size={10} />Published
              </button>
              {/* Republish button for pushing new edits */}
              <Button
                size="sm"
                className="bg-[#1E90FF] hover:bg-blue-400 text-white font-display font-bold text-xs tracking-widest uppercase"
                onClick={handlePublish}
                disabled={isSaving}
                title="Publish your latest changes"
              >
                {isSaving ? <Loader2 size={12} className="animate-spin" /> : <Globe size={12} />}
                <span className="ml-1">Publish Updates</span>
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              className="bg-[#1E90FF] hover:bg-blue-400 text-white font-display font-bold text-xs tracking-widest uppercase"
              onClick={handlePublish}
              disabled={isSaving}
            >
              {isSaving ? <Loader2 size={12} className="animate-spin" /> : <Globe size={12} />}
              <span className="ml-1">Publish</span>
            </Button>
          )}
        </div>
      </header>

      {/* ── Three-panel body ── */}
      <div className="flex flex-1 overflow-hidden">

        {/* ── LEFT: Course → Lesson → Pages hierarchy ── */}
        <aside className="w-64 bg-white border-r border-gray-200 flex flex-col overflow-hidden shrink-0">
          {/* Sidebar header */}
          <div className="px-3 py-2.5 border-b border-gray-100 bg-[#0F1C2E] flex items-center justify-between">
            <span className="font-display font-bold text-white text-xs flex items-center gap-1.5">
              <Layers size={13} className="text-[#1E90FF]" />Course Structure
            </span>
          </div>

          {/* Scrollable lesson + page tree — overflow-y-auto ensures all pages are reachable */}
          <div className="flex-1 overflow-y-auto py-1 min-h-0">

            {/* Course label */}
            <div className="px-3 py-1.5 flex items-center justify-between">
              <span className="text-[10px] font-display font-bold text-gray-400 uppercase tracking-widest">
                {course.title.length > 22 ? course.title.slice(0, 22) + "…" : course.title}
              </span>
            </div>

            {/* Ungrouped lessons */}
            {ungrouped.map((lesson) => {
              const isExpanded = expandedLessons.has(lesson.id);
              const isActive = activeLesson?.id === lesson.id;
              // Count pages (blocks) for this lesson from loaded blocks
              const pageCount = isActive ? blocks.length : 0;
              return (
                <div key={lesson.id}>
                  <LessonRow
                    lesson={lesson}
                    isActive={isActive}
                    isExpanded={isExpanded}
                    pageCount={pageCount}
                    onClick={() => void leaveLesson(() => {
                      setActiveLesson({ ...lesson });
                      setExpandedLessons(prev => { const n = new Set(Array.from(prev)); n.add(lesson.id); return n; });
                    })}
                    onDelete={() => deleteLesson.mutate({ id: lesson.id })}
                    onToggle={() => toggleLesson(lesson.id)}
                  />
                  {/* Pages under this lesson */}
                  {isExpanded && isActive && blocks.map((block, idx) => (
                    <PageRow
                      key={block.id}
                      block={block}
                      pageNumber={idx + 1}
                      isActive={activeBlockId === block.id}
                      onClick={() => {
                        setActiveBlockId(block.id);
                        setSelectedBlockId(block.id);
                      }}
                      onDelete={() => removeBlock(block.id)}
                    />
                  ))}
                  {/* Add Page button under expanded active lesson */}
                  {isExpanded && isActive && (
                    <button
                      onClick={() => setShowBlockPicker(true)}
                      className="w-full flex items-center gap-1.5 pl-8 pr-3 py-1.5 text-[#0047AB] hover:bg-blue-50 text-[11px] font-body transition-colors"
                    >
                      <FilePlus size={11} />Add Page
                    </button>
                  )}
                </div>
              );
            })}

            {/* Modules */}
            {sortedModules.map((mod) => {
              const lessons = lessonsByModule.get(mod.id) ?? [];
              const isModExpanded = expandedModules.has(mod.id);
              return (
                <div key={mod.id} className="mb-1">
                  <div className="flex items-center gap-1 px-3 py-1.5 cursor-pointer hover:bg-gray-50 group" onClick={() => toggleModule(mod.id)}>
                    <GripVertical size={11} className="text-gray-300 shrink-0" />
                    {isModExpanded ? <ChevronDown size={12} className="text-gray-400 shrink-0" /> : <ChevronRight size={12} className="text-gray-400 shrink-0" />}
                    <span className="font-display font-bold text-[#0F1C2E] text-xs flex-1 truncate">{mod.title}</span>
                    <span className="text-[9px] text-gray-400 font-body shrink-0">{lessons.length}</span>
                    <button
                      onClick={(e) => { e.stopPropagation(); if (window.confirm(`Delete module "${mod.title}"?`)) deleteModule.mutate({ id: mod.id }); }}
                      className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-600 transition-all ml-1"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                  {isModExpanded && lessons.map((lesson) => {
                    const isExpanded = expandedLessons.has(lesson.id);
                    const isActive = activeLesson?.id === lesson.id;
                    const pageCount = isActive ? blocks.length : 0;
                    return (
                      <div key={lesson.id} className="pl-4">
                        <LessonRow
                          lesson={lesson}
                          isActive={isActive}
                          isExpanded={isExpanded}
                          pageCount={pageCount}
                          onClick={() => void leaveLesson(() => {
                            setActiveLesson({ ...lesson });
                            setExpandedLessons(prev => { const n = new Set(Array.from(prev)); n.add(lesson.id); return n; });
                          })}
                          onDelete={() => deleteLesson.mutate({ id: lesson.id })}
                          onToggle={() => toggleLesson(lesson.id)}
                        />
                        {isExpanded && isActive && blocks.map((block, idx) => (
                          <PageRow
                            key={block.id}
                            block={block}
                            pageNumber={idx + 1}
                            isActive={activeBlockId === block.id}
                            onClick={() => {
                              setActiveBlockId(block.id);
                              setSelectedBlockId(block.id);
                            }}
                            onDelete={() => removeBlock(block.id)}
                          />
                        ))}
                        {isExpanded && isActive && (
                          <button
                            onClick={() => setShowBlockPicker(true)}
                            className="w-full flex items-center gap-1.5 pl-12 pr-3 py-1.5 text-[#0047AB] hover:bg-blue-50 text-[11px] font-body transition-colors"
                          >
                            <FilePlus size={11} />Add Page
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {isModExpanded && (
                    <button
                      onClick={() => { setShowAddLesson({ moduleId: mod.id }); setExpandedModules(p => { const n = new Set(Array.from(p)); n.add(mod.id); return n; }); }}
                      className="w-full flex items-center gap-1.5 pl-7 pr-3 py-1.5 text-[#0047AB] hover:bg-blue-50 text-[11px] font-body transition-colors"
                    >
                      <BookOpen size={11} />Add Lesson
                    </button>
                  )}
                </div>
              );
            })}

            {/* Spacer at bottom for scroll */}
            <div className="h-2" />
          </div>

          {/* Sidebar footer: Add Lesson + Course Settings */}
          <div className="border-t border-gray-100 p-2 space-y-1 shrink-0">
            <button
              onClick={() => setShowAddLesson({ moduleId: null })}
              className="w-full flex items-center justify-center gap-1.5 py-2 bg-[#0047AB] hover:bg-[#1565C0] text-white rounded-lg text-xs font-display font-bold transition-colors"
            >
              <BookOpen size={12} />Add Lesson
            </button>
            <button
              onClick={() => void leaveLesson(() => { setActiveLesson(null); setRightPanel("course"); })}
              className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-gray-500 hover:text-[#0047AB] hover:bg-blue-50 text-xs font-body transition-colors"
            >
              <Settings size={12} />Course Settings
            </button>
          </div>
        </aside>

        {/* ── CENTER: Page editor (one page at a time) ── */}
        <main className="flex-1 flex flex-col overflow-hidden">
          {showPublishedScreen ? (
            /* Published confirmation screen */
            <PublishedBanner
              courseTitle={course.title}
              onEdit={() => setShowPublishedScreen(false)}
              onPreview={() => { setShowPublishedScreen(false); setShowPreview(true); }}
            />
          ) : activeLesson ? (
            <>
              {/* Lesson header bar */}
              <div className="bg-white border-b border-gray-200 px-4 py-2 flex items-center gap-3 shrink-0">
                <BookOpen size={16} className="text-gray-400" />
                <span className="font-display font-bold text-[#0F1C2E] text-sm truncate flex-1">{activeLesson.title}</span>
                <span className="text-xs text-gray-400 font-body shrink-0">
                  {activeBlockId ? `Page ${blocks.findIndex(b => b.id === activeBlockId) + 1} of ${blocks.length}` : `${blocks.length} page${blocks.length !== 1 ? "s" : ""}`}
                </span>
                {/* Save status indicator */}
                <span className="text-xs font-body shrink-0 flex items-center gap-1">
                  {saveStatus === "saving" ? (
                    <span className="flex items-center gap-1 text-gray-400"><Loader2 size={11} className="animate-spin" />Saving…</span>
                  ) : saveStatus === "saved" ? (
                    <span className="flex items-center gap-1 text-green-600"><CheckCircle2 size={11} />Saved</span>
                  ) : isDirty ? (
                    <span className="text-amber-500">Unsaved</span>
                  ) : null}
                </span>
                {/* Undo / redo */}
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    title="Undo (Ctrl+Z)"
                    onClick={handleUndo}
                    disabled={blockHistory.index <= 0}
                    className="p-1.5 rounded-md text-gray-400 hover:text-[#0047AB] hover:bg-gray-100 disabled:opacity-30 disabled:hover:text-gray-400 disabled:hover:bg-transparent transition-colors"
                  >
                    <Undo2 size={14} />
                  </button>
                  <button
                    title="Redo (Ctrl+Shift+Z)"
                    onClick={handleRedo}
                    disabled={blockHistory.index >= blockHistory.stack.length - 1}
                    className="p-1.5 rounded-md text-gray-400 hover:text-[#0047AB] hover:bg-gray-100 disabled:opacity-30 disabled:hover:text-gray-400 disabled:hover:bg-transparent transition-colors"
                  >
                    <Redo2 size={14} />
                  </button>
                </div>
                {/* Device preview toggle */}
                <div className="flex items-center gap-0.5 bg-gray-100 rounded-lg p-0.5 shrink-0">
                  <button
                    title="Desktop view"
                    onClick={() => setPreviewDevice("desktop")}
                    className={cn(
                      "flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-display font-bold transition-colors",
                      previewDevice === "desktop"
                        ? "bg-white text-[#0047AB] shadow-sm"
                        : "text-gray-400 hover:text-gray-600"
                    )}
                  >
                    <Monitor size={12} />Desktop
                  </button>
                  <button
                    title="Mobile view"
                    onClick={() => setPreviewDevice("mobile")}
                    className={cn(
                      "flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-display font-bold transition-colors",
                      previewDevice === "mobile"
                        ? "bg-white text-[#0047AB] shadow-sm"
                        : "text-gray-400 hover:text-gray-600"
                    )}
                  >
                    <Smartphone size={12} />Mobile
                  </button>
                </div>
              </div>

              {/* Page navigation tabs — drag to reorder (mouse or keyboard) */}
              {blocks.length > 0 && (
                <div className="bg-gray-50 border-b border-gray-200 px-4 py-1.5 flex items-center gap-1 overflow-x-auto shrink-0">
                  <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleBlockDragEnd}>
                    <SortableContext items={blocks.map(b => b.id)} strategy={horizontalListSortingStrategy}>
                      {blocks.map((block, idx) => (
                        <SortablePageTab
                          key={block.id}
                          block={block}
                          index={idx}
                          isActive={activeBlockId === block.id}
                          onSelect={() => { setActiveBlockId(block.id); setSelectedBlockId(block.id); }}
                          onDuplicate={() => duplicateBlock(block.id)}
                          onDelete={() => { if (window.confirm("Delete this page? This cannot be undone.")) removeBlock(block.id); }}
                        />
                      ))}
                    </SortableContext>
                  </DndContext>
                  <button
                    onClick={() => setShowBlockPicker(true)}
                    className="shrink-0 flex items-center gap-1 px-3 py-1 rounded-md border-2 border-dashed border-gray-300 text-gray-400 hover:border-[#0047AB] hover:text-[#0047AB] text-xs font-body transition-colors"
                  >
                    <Plus size={11} />New Page
                  </button>
                </div>
              )}

              {/* Active page content */}
              <div className="flex-1 overflow-y-auto bg-[#F4F6F8]">
                {activeBlock ? (
                  <div className={cn(
                    "mx-auto py-6 px-4 transition-all duration-300",
                    previewDevice === "mobile" ? "max-w-97.5" : "max-w-3xl px-8"
                  )}>
                    {/* Canvas toolbar shown above canvas_slide blocks */}
                    {activeBlock.type === "canvas_slide" && (
                      <CanvasToolbar onAddElement={addCanvasElement} />
                    )}
                    {/* Device frame wrapper */}
                    {previewDevice === "mobile" && (
                      <div className="flex items-center justify-center gap-2 mb-3">
                        <Smartphone size={14} className="text-gray-400" />
                        <span className="text-[11px] font-body text-gray-400">Mobile preview — 390px</span>
                      </div>
                    )}
                    {/* Block editor for the active page — single-page view, no DnD wrapper needed */}
                    <div
                      className={cn(
                        "rounded-xl border-2 shadow-md bg-white overflow-hidden transition-all duration-300",
                        previewDevice === "mobile"
                          ? "border-gray-300 shadow-gray-200 rounded-3xl"
                          : "border-[#0047AB] shadow-blue-100"
                      )}
                      onClick={() => setSelectedBlockId(activeBlock.id)}
                    >
                      <BlockEditorContent
                        block={activeBlock}
                        onUpdate={(data) => updateBlockData(activeBlock.id, data)}
                      />
                    </div>
                  </div>
                ) : (
                  /* Empty lesson — no pages yet */
                  <div className="flex-1 flex items-center justify-center h-full">
                    <div className="text-center max-w-sm py-16">
                      <div className="w-16 h-16 rounded-2xl bg-[#0047AB]/10 flex items-center justify-center mx-auto mb-4">
                        <FilePlus size={28} className="text-[#0047AB]" />
                      </div>
                      <h3 className="font-display font-extrabold text-[#0F1C2E] text-lg mb-2">No pages yet</h3>
                      <p className="text-gray-400 font-body text-sm leading-relaxed mb-5">
                        Add your first page to start building this lesson. Each page is one screen the learner sees.
                      </p>
                      <Button
                        className="bg-[#0047AB] hover:bg-[#1565C0] text-white font-display font-bold text-xs tracking-widest uppercase"
                        onClick={() => setShowBlockPicker(true)}
                      >
                        <Plus size={14} className="mr-1" />Add First Page
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            /* No lesson selected */
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center max-w-sm">
                <div className="w-20 h-20 rounded-2xl bg-[#0047AB]/10 flex items-center justify-center mx-auto mb-5">
                  <BookOpen size={36} className="text-[#0047AB]" />
                </div>
                <h2 className="font-display font-extrabold text-[#0F1C2E] text-xl mb-2">Select a Lesson</h2>
                <p className="text-gray-400 font-body text-sm leading-relaxed">Choose a lesson from the sidebar to start editing, or create a new one to begin building your course.</p>
                <Button
                  className="mt-5 bg-[#0047AB] hover:bg-[#1565C0] text-white font-display font-bold text-xs tracking-widest uppercase"
                  onClick={() => setShowAddLesson({ moduleId: null })}
                >
                  <Plus size={14} className="mr-1" />New Lesson
                </Button>
              </div>
            </div>
          )}
        </main>

        {/* ── RIGHT: Settings panel ── */}
        <aside className="w-64 bg-white border-l border-gray-200 flex flex-col overflow-hidden shrink-0">
          <div className="flex border-b border-gray-100">
            <button
              onClick={() => setRightPanel("page")}
              className={cn("flex-1 py-2.5 text-[11px] font-display font-bold transition-colors", rightPanel === "page" ? "text-[#0047AB] border-b-2 border-[#0047AB]" : "text-gray-400 hover:text-gray-600")}
            >Page</button>
            <button
              onClick={() => setRightPanel("lesson")}
              className={cn("flex-1 py-2.5 text-[11px] font-display font-bold transition-colors", rightPanel === "lesson" ? "text-[#0047AB] border-b-2 border-[#0047AB]" : "text-gray-400 hover:text-gray-600")}
            >Lesson</button>
            <button
              onClick={() => setRightPanel("course")}
              className={cn("flex-1 py-2.5 text-[11px] font-display font-bold transition-colors", rightPanel === "course" ? "text-[#0047AB] border-b-2 border-[#0047AB]" : "text-gray-400 hover:text-gray-600")}
            >Course</button>
          </div>
          <div className="flex-1 overflow-y-auto">
            {/* Page panel: shows info about the current active page */}
            {rightPanel === "page" && activeBlock ? (
              <div className="p-4 space-y-4">
                <div className="space-y-1">
                  <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Page Type</Label>
                  <div className="flex items-center gap-2 px-3 py-2 bg-gray-50 rounded-lg border border-gray-200">
                    <span className="text-sm font-body text-gray-700 capitalize">
                      {activeBlock.type === "canvas_slide" ? "Canvas Slide" :
                       activeBlock.type === "text" ? "Rich Text" :
                       activeBlock.type.replace(/_/g, " ")}
                    </span>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="font-display font-bold text-[#0F1C2E] text-xs uppercase tracking-widest">Page Number</Label>
                  <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-200 text-sm font-body text-gray-700">
                    {blocks.findIndex(b => b.id === activeBlock.id) + 1} of {blocks.length}
                  </div>
                </div>
                <Separator />
                {/* Page navigation */}
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 text-xs font-display font-bold"
                    disabled={blocks.findIndex(b => b.id === activeBlock.id) === 0}
                    onClick={() => {
                      const idx = blocks.findIndex(b => b.id === activeBlock.id);
                      if (idx > 0) { setActiveBlockId(blocks[idx - 1].id); }
                    }}
                  >← Prev</Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 text-xs font-display font-bold"
                    disabled={blocks.findIndex(b => b.id === activeBlock.id) === blocks.length - 1}
                    onClick={() => {
                      const idx = blocks.findIndex(b => b.id === activeBlock.id);
                      if (idx < blocks.length - 1) { setActiveBlockId(blocks[idx + 1].id); }
                    }}
                  >Next →</Button>
                </div>
                <Button
                  variant="outline"
                  className="w-full font-display font-bold text-xs tracking-widest uppercase"
                  onClick={() => duplicateBlock(activeBlock.id)}
                >
                  <Copy size={12} className="mr-1" />Duplicate Page
                </Button>
                <Button
                  variant="outline"
                  className="w-full text-red-500 hover:text-red-700 hover:bg-red-50 border-red-200 font-display font-bold text-xs tracking-widest uppercase"
                  onClick={() => { if (window.confirm("Delete this page? This cannot be undone.")) removeBlock(activeBlock.id); }}
                >
                  <Trash2 size={12} className="mr-1" />Delete Page
                </Button>
              </div>
            ) : rightPanel === "page" ? (
              <div className="p-5 text-center text-gray-400 text-sm font-body mt-10">Select a page to see its settings.</div>
            ) : null}

            {/* Lesson panel */}
            {rightPanel === "lesson" && activeLesson ? (
              <LessonSettingsPanel
                lesson={activeLesson} title={lessonTitle} required={lessonRequired}
                onTitleChange={(v) => { setLessonTitle(v); setActiveLesson((p) => p ? { ...p, title: v, isDirty: true } : p); }}
                onRequiredChange={(v) => { setLessonRequired(v); setActiveLesson((p) => p ? { ...p, isDirty: true } : p); }}
                onDelete={() => { if (window.confirm(`Delete "${activeLesson.title}"?`)) deleteLesson.mutate({ id: activeLesson.id }); }}
                onSave={handleSaveLesson} isSaving={isSaving}
              />
            ) : rightPanel === "lesson" ? (
              <div className="p-5 text-center text-gray-400 text-sm font-body mt-10">Select a lesson to see its settings.</div>
            ) : null}

            {/* Course panel */}
            {rightPanel === "course" && (
              <CourseSettingsPanel
                title={courseTitle} description={courseDesc} category={courseCategory} passScore={coursePassScore}
                issuesCertificate={courseIssuesCert} certificateTitle={courseCertTitle} duration={courseDuration} status={courseStatus}
                onTitleChange={editSetting(setCourseTitle)} onDescChange={editSetting(setCourseDesc)} onCategoryChange={editSetting(setCourseCategory)}
                onPassScoreChange={editSetting(setCoursePassScore)} onIssuesCertChange={editSetting(setCourseIssuesCert)}
                onCertificateTitleChange={editSetting(setCourseCertTitle)}
                onDurationChange={editSetting(setCourseDuration)} onStatusChange={editSetting(setCourseStatus)}
                onSave={handleSaveCourse} isSaving={isSaving}
                totalLessons={totalLessons} totalMinutes={courseDuration}
              />
            )}
          </div>
        </aside>
      </div>

      {/* ── Add Module Dialog ── */}
      <Dialog open={showAddModule} onOpenChange={setShowAddModule}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle className="font-display font-bold text-[#0F1C2E]">Add Module</DialogTitle></DialogHeader>
          <div className="space-y-3 py-2">
            <Label className="font-display font-bold text-[#0F1C2E] text-sm">Module Title</Label>
            <Input
              value={newModuleTitle}
              onChange={(e) => setNewModuleTitle(e.target.value)}
              placeholder="e.g. Fall Protection Fundamentals"
              className="font-body"
              onKeyDown={(e) => { if (e.key === "Enter" && newModuleTitle.trim()) createModule.mutate({ courseId, title: newModuleTitle.trim() }); }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddModule(false)}>Cancel</Button>
            <Button
              className="bg-[#0047AB] hover:bg-[#1565C0] text-white font-display font-bold text-xs tracking-widest uppercase"
              onClick={() => { if (newModuleTitle.trim()) createModule.mutate({ courseId, title: newModuleTitle.trim() }); }}
              disabled={!newModuleTitle.trim() || createModule.isPending}
            >
              {createModule.isPending ? <Loader2 size={12} className="animate-spin mr-1" /> : null}Add Module
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Add Lesson Dialog ── */}
      <Dialog open={!!showAddLesson} onOpenChange={(o) => !o && setShowAddLesson(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle className="font-display font-bold text-[#0F1C2E]">Add Lesson</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label className="font-display font-bold text-[#0F1C2E] text-sm">Lesson Title</Label>
              <Input
                value={newLessonTitle}
                onChange={(e) => setNewLessonTitle(e.target.value)}
                placeholder="e.g. Introduction to Scaffold Safety"
                className="font-body"
                autoFocus
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddLesson(null)}>Cancel</Button>
            <Button
              className="bg-[#0047AB] hover:bg-[#1565C0] text-white font-display font-bold text-xs tracking-widest uppercase"
              onClick={() => {
                if (newLessonTitle.trim() && showAddLesson !== null) {
                  createLesson.mutate({
                    courseId,
                    moduleId: showAddLesson.moduleId,
                    title: newLessonTitle.trim(),
                  });
                }
              }}
              disabled={!newLessonTitle.trim() || createLesson.isPending}
            >
              {createLesson.isPending ? <Loader2 size={12} className="animate-spin mr-1" /> : null}Add Lesson
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Preview overlay (learner view) ── */}
      {showPreview && (
        <CoursePreview
          courseName={course.title}
          lessons={allLessons.map((l) => ({
            id: l.id,
            title: l.title,
            // The lesson currently open in the editor uses the live (possibly
            // unsaved) `blocks` state; every other lesson uses its last-saved blocks.
            blocks: (l.id === activeLesson?.id ? blocks : l.blocks ?? []).map((b) => ({
              id: "id" in b ? b.id : b._id,
              type: b.type,
              data: b.data,
            })),
          }))}
          initialLessonId={activeLesson?.id ?? allLessons[0]?.id ?? ""}
          isDirty={isDirty}
          onClose={() => setShowPreview(false)}
        />
      )}

      {/* ── Template Library modal ── */}
      {showTemplateLibrary && (
        <TemplateLibrary
          onSelect={async (slideData: CanvasSlideData) => {
            if (!activeLesson) return;
            try {
              const result = await createBlock.mutateAsync({
                lessonId: activeLesson.id,
                type: "canvas_slide",
                data: slideData as unknown as BlockData,
              });
              const newBlock: DraftBlock = {
                id: result._id,
                dbId: result._id,
                lessonId: activeLesson.id,
                type: "canvas_slide",
                data: slideData as unknown as BlockData,
                sortOrder: blocks.length,
              };
              setBlocks(prev => [...prev, newBlock]);
              setActiveBlockId(result._id);
              toast.success("Template applied");
            } catch (err) {
              toast.error(err instanceof ApiError ? err.message : "Failed to apply template");
            }
            setShowTemplateLibrary(false);
          }}
          onClose={() => setShowTemplateLibrary(false)}
        />
      )}

      {/* ── Block picker overlay ── */}
      {showBlockPicker && (
        <BlockPicker
          onAdd={addBlock}
          onClose={() => setShowBlockPicker(false)}
        />
      )}
    </div>
  );
}
