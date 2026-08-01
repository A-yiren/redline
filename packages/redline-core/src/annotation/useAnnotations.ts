/**
 * 标注状态 + 持久化 —— 包一层宿主的 annotationStore（opencodex 里是 kv.rs），
 * 不关心具体存哪，宿主换了这个 hook 不用改。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RedlineHost } from "../host-adapter";
import { annotationStoreKey } from "../host-adapter";
import type { RedlineAnnotation, RedlineAnnotationExport, RedlineDocument } from "../document-model";
import { exportAnnotations, formatAnnotationsAsText } from "../document-model";

export function useAnnotations(host: RedlineHost, doc: RedlineDocument | null) {
  const [annotations, setAnnotations] = useState<RedlineAnnotation[]>([]);
  const [loaded, setLoaded] = useState(false);
  const sourcePath = doc?.sourcePath;
  const sourceSha256 = doc?.sourceSha256;
  const writeQueue = useRef(Promise.resolve());

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setAnnotations([]);
    if (!sourcePath) {
      setLoaded(true);
      return;
    }
    (async () => {
      // 有源哈希时绝不回退读取旧的「只按路径」标注；同一路径换了文件内容，
      // 旧 bbox/unitId 不能静默套到新原件上。
      const raw = await host.annotationStore.get(annotationStoreKey(sourcePath, sourceSha256));
      if (cancelled) return;
      try {
        setAnnotations(raw ? parseStoredAnnotations(raw) : []);
      } catch {
        setAnnotations([]);
      }
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [host, sourcePath, sourceSha256]);

  const persist = useCallback(
    (next: RedlineAnnotation[]) => {
      if (!sourcePath) return;
      const key = annotationStoreKey(sourcePath, sourceSha256);
      // annotationStore 可能是异步磁盘/IPC。串行写入，避免快速新增再删除时旧写入最后落盘。
      writeQueue.current = writeQueue.current
        .catch(() => undefined)
        .then(() => host.annotationStore.set(key, JSON.stringify(next)))
        .catch(() => undefined);
    },
    [host, sourcePath, sourceSha256],
  );

  const addAnnotation = useCallback(
    (a: RedlineAnnotation) => {
      setAnnotations((prev) => {
        const next = [...prev, a];
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const removeAnnotation = useCallback(
    (id: string) => {
      setAnnotations((prev) => {
        const next = prev.filter((a) => a.id !== id);
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const updateAnnotation = useCallback(
    (id: string, patch: Pick<RedlineAnnotation, "note">) => {
      const note = patch.note.trim();
      if (!note) return;
      setAnnotations((prev) => {
        const next = prev.map((annotation) =>
          annotation.id === id ? { ...annotation, note } : annotation,
        );
        persist(next);
        return next;
      });
    },
    [persist],
  );

  /** 把当前全部标注格式化成一段文字，供"发给终端"按钮直接写入 agent 的输入。 */
  const exportText = useCallback((): string | null => {
    if (!doc || annotations.length === 0) return null;
    const exported: RedlineAnnotationExport = exportAnnotations(doc, annotations);
    return formatAnnotationsAsText(exported, doc);
  }, [doc, annotations]);

  return { annotations, loaded, addAnnotation, updateAnnotation, removeAnnotation, exportText };
}

function parseStoredAnnotations(raw: string): RedlineAnnotation[] {
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) return [];
  return value.filter(isStoredAnnotation).map((annotation) => ({
    ...annotation,
    bbox: annotation.bbox
      ? {
          x: clamp(annotation.bbox.x),
          y: clamp(annotation.bbox.y),
          width: clamp(annotation.bbox.width),
          height: clamp(annotation.bbox.height),
        }
      : undefined,
    points: annotation.points?.map((point) => ({ x: clamp(point.x), y: clamp(point.y) })),
  }));
}

function isStoredAnnotation(value: unknown): value is RedlineAnnotation {
  if (!value || typeof value !== "object") return false;
  const annotation = value as Partial<RedlineAnnotation>;
  return (
    typeof annotation.id === "string" &&
    typeof annotation.unitId === "string" &&
    ["rect", "arrow", "freehand", "note"].includes(annotation.kind ?? "") &&
    typeof annotation.note === "string" &&
    typeof annotation.createdAt === "number"
  );
}

function clamp(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
