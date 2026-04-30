import { ChangeEvent, TouchEvent, useEffect, useMemo, useRef, useState } from "react";

type GalleryImage = {
  id: string;
  name: string;
  src: string;
  link: string;
};

const AUTO_SWITCH_MS = 10_000;
const LONG_PRESS_MS = 5_000;
const STORAGE_KEY = "gallery-state";
const SETTINGS_STORAGE_KEY = "gallery-settings-v1";
const DB_NAME = "photo-screen-gallery-db";
const DB_VERSION = 1;
const STORE_NAME = "appState";
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg"]);
const INTERVAL_OPTIONS = [
  { label: "Отключено", value: 0 },
  { label: "5 секунд", value: 5_000 },
  { label: "10 секунд", value: 10_000 },
  { label: "15 секунд", value: 15_000 },
  { label: "30 секунд", value: 30_000 },
  { label: "60 секунд", value: 60_000 },
];

type PersistedState = {
  images: GalleryImage[];
  autoSwitchMs: number;
  fullscreenBatchSize?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
};

type PersistedSettings = {
  autoSwitchMs: number;
  fullscreenBatchSize: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  updatedAt: number;
};

const normalizeUrl = (rawUrl: string) => {
  const trimmedUrl = rawUrl.trim();
  if (!trimmedUrl) return null;

  try {
    return new URL(trimmedUrl).toString();
  } catch {
    try {
      return new URL(`https://${trimmedUrl}`).toString();
    } catch {
      return null;
    }
  }
};

const openDatabase = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Не удалось открыть базу данных"));
  });

const loadPersistedState = async () => {
  const db = await openDatabase();

  try {
    return await new Promise<PersistedState | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(STORAGE_KEY);

      request.onsuccess = () => {
        const state = request.result as PersistedState | undefined;
        resolve(state ?? null);
      };
      request.onerror = () => reject(request.error ?? new Error("Ошибка чтения данных"));
    });
  } finally {
    db.close();
  }
};

const savePersistedState = async (state: PersistedState) => {
  const db = await openDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const request = store.put(state, STORAGE_KEY);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error("Ошибка записи данных"));
    });
  } finally {
    db.close();
  }
};

export default function App() {
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [browserUrl, setBrowserUrl] = useState<string | null>(null);
  const [autoSwitchMs, setAutoSwitchMs] = useState(AUTO_SWITCH_MS);
  const [fullscreenBatchSize, setFullscreenBatchSize] = useState<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9>(1);
  const [, setClosePressCount] = useState(0);
  const [error, setError] = useState<string>("");
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isRestoringState, setIsRestoringState] = useState(true);
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  const skipTapOpenRef = useRef(false);
  const longPressTimeoutRef = useRef<number | null>(null);
  const [dragSourceId, setDragSourceId] = useState<string | null>(null);
  const [dragTargetId, setDragTargetId] = useState<string | null>(null);
  const [dragPointerId, setDragPointerId] = useState<number | null>(null);

  const hasImages = images.length > 0;

  const clearLongPressTimer = () => {
    if (longPressTimeoutRef.current !== null) {
      window.clearTimeout(longPressTimeoutRef.current);
      longPressTimeoutRef.current = null;
    }
  };

  const applySavedSettings = (settings: Partial<PersistedSettings>) => {
    if (typeof settings.autoSwitchMs === "number") {
      setAutoSwitchMs(settings.autoSwitchMs);
    }

    if (typeof settings.fullscreenBatchSize === "number" && [1, 2, 3, 4, 5, 6, 7, 8, 9].includes(settings.fullscreenBatchSize)) {
      setFullscreenBatchSize(settings.fullscreenBatchSize);
    }
  };

  const buildPersistedState = (): PersistedState => ({
    images,
    autoSwitchMs,
    fullscreenBatchSize,
  });

  const persistSettingsImmediately = (overrides: Partial<PersistedSettings>) => {
    const nextAutoSwitchMs = overrides.autoSwitchMs ?? autoSwitchMs;
    const nextFullscreenBatch = overrides.fullscreenBatchSize ?? fullscreenBatchSize;

    try {
      const payload: PersistedSettings = {
        autoSwitchMs: nextAutoSwitchMs,
        fullscreenBatchSize: nextFullscreenBatch,
        updatedAt: Date.now(),
      };
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload));
      void savePersistedState({
        images,
        autoSwitchMs: nextAutoSwitchMs,
        fullscreenBatchSize: nextFullscreenBatch,
      });
    } catch {
      // Ignore backup write errors, periodic state persistence will still run.
    }
  };

  const saveSettingsBackup = () => {
    try {
      const payload: PersistedSettings = {
        autoSwitchMs,
        fullscreenBatchSize,
        updatedAt: Date.now(),
      };
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore backup write errors, IndexedDB remains primary storage.
    }
  };
  const selectedImage = useMemo(() => {
    if (selectedIndex === null) return null;
    return images[selectedIndex] ?? null;
  }, [images, selectedIndex]);

  const visibleFullscreenImages = useMemo(() => {
    if (selectedIndex === null || images.length === 0) return [] as GalleryImage[];

    const count = Math.min(fullscreenBatchSize, images.length);
    return Array.from({ length: count }, (_, index) => images[(selectedIndex + index) % images.length]);
  }, [images, selectedIndex, fullscreenBatchSize]);

  useEffect(() => {
    if (selectedIndex === null || browserUrl || images.length < 2 || autoSwitchMs <= 0) return;

    const step = fullscreenBatchSize;
    const intervalId = window.setInterval(() => {
      setSelectedIndex((current) => {
        if (current === null) return current;
        return (current + step) % images.length;
      });
    }, autoSwitchMs);

    return () => window.clearInterval(intervalId);
  }, [selectedIndex, images.length, browserUrl, autoSwitchMs, fullscreenBatchSize]);

  useEffect(() => {
    let isActive = true;

    const restoreState = async () => {
      try {
        const parsedState = await loadPersistedState();
        if (parsedState && isActive) {
          if (Array.isArray(parsedState.images)) {
            setImages(
              parsedState.images.filter(
                (image) =>
                  typeof image?.id === "string" &&
                  typeof image?.name === "string" &&
                  typeof image?.src === "string" &&
                  typeof image?.link === "string",
              ),
            );
          }

          applySavedSettings(parsedState);

          try {
            const settingsBackup = localStorage.getItem(SETTINGS_STORAGE_KEY);
            if (settingsBackup) {
              applySavedSettings(JSON.parse(settingsBackup) as PersistedSettings);
            }
          } catch {
            // Ignore backup parsing errors and continue with DB values.
          }

        }

        if (navigator.storage?.persist) {
          await navigator.storage.persist();
        }
      } catch {
        if (isActive) {
          setError("Не удалось восстановить сохраненные данные галереи.");
        }
      } finally {
        if (isActive) {
          setIsRestoringState(false);
        }
      }
    };

    void restoreState();

    return () => {
      isActive = false;
    };
  }, []);

  useEffect(() => {
    if (isRestoringState) return;

    const persistState = async () => {
      try {
        const nextSnapshot = buildPersistedState();
        saveSettingsBackup();
        await savePersistedState(nextSnapshot);
      } catch {
        setError("Не удалось сохранить данные. Возможно, недостаточно места в хранилище.");
      }
    };

    void persistState();
  }, [images, autoSwitchMs, fullscreenBatchSize, isRestoringState]);

  useEffect(() => {
    if (isRestoringState) return;

    const flushPersistedData = () => {
      const snapshot = buildPersistedState();
      saveSettingsBackup();
      void savePersistedState(snapshot);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushPersistedData();
      }
    };

    window.addEventListener("pagehide", flushPersistedData);
    window.addEventListener("beforeunload", flushPersistedData);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("pagehide", flushPersistedData);
      window.removeEventListener("beforeunload", flushPersistedData);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [images, autoSwitchMs, fullscreenBatchSize, isRestoringState]);

  const fileToDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          resolve(reader.result);
          return;
        }
        reject(new Error("Не удалось прочитать файл"));
      };
      reader.onerror = () => reject(new Error("Ошибка чтения файла"));
      reader.readAsDataURL(file);
    });

  const handleAddImages = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files?.length) return;

    const acceptedFiles = Array.from(files).filter((file) => ALLOWED_IMAGE_TYPES.has(file.type));

    if (!acceptedFiles.length) {
      setError("Поддерживаются только файлы PNG и JPG/JPEG.");
      return;
    }

    setIsLoadingFiles(true);

    let nextImages: GalleryImage[] = [];
    try {
      const dataUrls = await Promise.all(acceptedFiles.map((file) => fileToDataUrl(file)));
      nextImages = acceptedFiles.map((file, index) => ({
        id: `${file.name}-${crypto.randomUUID()}`,
        name: file.name,
        src: dataUrls[index],
        link: "",
      }));
    } catch {
      setError("Не удалось обработать выбранные изображения.");
      setIsLoadingFiles(false);
      return;
    }

    if (!nextImages.length) {
      setError("Поддерживаются только файлы PNG и JPG/JPEG.");
      setIsLoadingFiles(false);
      return;
    }

    setError("");
    setImages((current) => [...current, ...nextImages]);
    setIsLoadingFiles(false);
    event.target.value = "";
  };

  const handleMove = (index: number, direction: "up" | "down") => {
    setImages((current) => {
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= current.length) return current;

      const updated = [...current];
      [updated[index], updated[targetIndex]] = [updated[targetIndex], updated[index]];

      setSelectedIndex((selected) => {
        if (selected === null) return selected;
        if (selected === index) return targetIndex;
        if (selected === targetIndex) return index;
        return selected;
      });

      return updated;
    });
  };

  const handleDelete = (index: number) => {
    setImages((currentImages) => {
      const toDelete = currentImages[index];
      if (!toDelete) return currentImages;

      const updated = currentImages.filter((_, imageIndex) => imageIndex !== index);

      setSelectedIndex((selected) => {
        if (selected === null) return selected;
        if (updated.length === 0) return null;
        if (selected === index) return Math.min(index, updated.length - 1);
        if (selected > index) return selected - 1;
        return selected;
      });

      return updated;
    });
  };

  const handleDeleteAll = () => {
    setImages([]);
    setSelectedIndex(null);
    setBrowserUrl(null);
    setClosePressCount(0);
    setError("");
  };

  const updateLink = (index: number, link: string) => {
    setImages((current) => current.map((image, imageIndex) => (imageIndex === index ? { ...image, link } : image)));
  };

  const openImageLink = (rawUrl: string) => {
    const normalizedUrl = normalizeUrl(rawUrl);
    if (!normalizedUrl) {
      setError("Введите корректную ссылку, например https://example.com");
      return;
    }

    setBrowserUrl(normalizedUrl);
    setError("");
  };

  const moveImageByIds = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    const focusedImageId = selectedImage?.id ?? null;

    setImages((currentImages) => {
      const sourceIndex = currentImages.findIndex((image) => image.id === sourceId);
      const targetIndex = currentImages.findIndex((image) => image.id === targetId);
      if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) {
        return currentImages;
      }

      const updated = [...currentImages];
      // Swap two tiles so the target takes source place and vice versa.
      [updated[sourceIndex], updated[targetIndex]] = [updated[targetIndex], updated[sourceIndex]];

      if (focusedImageId) {
        const nextSelectedIndex = updated.findIndex((image) => image.id === focusedImageId);
        if (nextSelectedIndex >= 0) {
          setSelectedIndex(nextSelectedIndex);
        }
      }

      return updated;
    });
  };

  const beginLongPressReorder = (imageId: string, pointerId: number) => {
    clearLongPressTimer();
    setDragPointerId(pointerId);
    longPressTimeoutRef.current = window.setTimeout(() => {
      setDragSourceId(imageId);
      setDragTargetId(imageId);
      skipTapOpenRef.current = true;
    }, LONG_PRESS_MS);
  };

  const updateReorderTarget = (clientX: number, clientY: number, pointerId: number) => {
    if (!dragSourceId || dragPointerId !== pointerId) return;

    const targetElement = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-fullscreen-tile-id]");

    const targetId = targetElement?.dataset.fullscreenTileId;
    if (targetId) {
      setDragTargetId(targetId);
    }
  };

  const finishReorder = () => {
    clearLongPressTimer();

    if (dragSourceId && dragTargetId && dragSourceId !== dragTargetId) {
      moveImageByIds(dragSourceId, dragTargetId);
      skipTapOpenRef.current = true;
    }

    setDragSourceId(null);
    setDragTargetId(null);
    setDragPointerId(null);
  };

  useEffect(() => {
    return () => clearLongPressTimer();
  }, []);

  const goToPrev = () => {
    const step = fullscreenBatchSize;
    setSelectedIndex((current) => {
      if (current === null) return current;
      return (current - step + images.length) % images.length;
    });
  };

  const goToNext = () => {
    const step = fullscreenBatchSize;
    setSelectedIndex((current) => {
      if (current === null) return current;
      return (current + step) % images.length;
    });
  };

  const handleTouchStart = (event: TouchEvent<HTMLElement>) => {
    const touch = event.touches[0];
    touchStartX.current = touch.clientX;
    touchStartY.current = touch.clientY;
    skipTapOpenRef.current = false;
  };

  const handleTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const startX = touchStartX.current;
    const startY = touchStartY.current;
    if (startX === null || startY === null) return;

    const touch = event.changedTouches[0];
    const deltaX = touch.clientX - startX;
    const deltaY = touch.clientY - startY;
    const swipeThreshold = 50;

    // Горизонтальный жест перелистывает слайды и не открывает ссылку по тапу.
    if (Math.abs(deltaX) > swipeThreshold && Math.abs(deltaX) > Math.abs(deltaY)) {
      skipTapOpenRef.current = true;
      if (deltaX > 0) {
        goToPrev();
      } else {
        goToNext();
      }
    }

    touchStartX.current = null;
    touchStartY.current = null;
  };

  const multiImageGridClass =
    fullscreenBatchSize === 2
      ? "grid-cols-1 grid-rows-2 landscape:grid-cols-2 landscape:grid-rows-1"
      : fullscreenBatchSize === 3
        ? "grid-cols-1 grid-rows-3 landscape:grid-cols-3 landscape:grid-rows-1"
        : fullscreenBatchSize === 4
          ? "grid-cols-2 grid-rows-2"
          : fullscreenBatchSize <= 6
            ? "grid-cols-3 grid-rows-2"
            : fullscreenBatchSize <= 8
              ? "grid-cols-4 grid-rows-2"
              : "grid-cols-3 grid-rows-3";

  const useCenteredOddLowerRow =
    visibleFullscreenImages.length > 4 && visibleFullscreenImages.length % 2 === 1 && visibleFullscreenImages.length !== 9;
  const topRowCount = Math.ceil(visibleFullscreenImages.length / 2);
  const topRowImages = visibleFullscreenImages.slice(0, topRowCount);
  const bottomRowImages = visibleFullscreenImages.slice(topRowCount);

  const renderFullscreenTile = (image: GalleryImage) => (
    <button
      key={image.id}
      type="button"
      data-fullscreen-tile-id={image.id}
      className={`block h-full w-full overflow-hidden rounded-2xl bg-transparent ${
        dragSourceId === image.id ? "ring-2 ring-cyan-300" : ""
      }`}
      onPointerDown={(event) => {
        if (fullscreenBatchSize <= 1) return;
        beginLongPressReorder(image.id, event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!dragSourceId) return;
        updateReorderTarget(event.clientX, event.clientY, event.pointerId);
      }}
      onPointerUp={() => finishReorder()}
      onPointerCancel={() => finishReorder()}
      onClick={() => {
        if (dragSourceId) return;
        if (skipTapOpenRef.current) {
          skipTapOpenRef.current = false;
          return;
        }

        if (image.link.trim()) {
          openImageLink(image.link);
        } else {
          setError("Для этого изображения не добавлена ссылка.");
        }
      }}
    >
      <img src={image.src} alt={image.name} className="h-full w-full rounded-2xl object-contain" />
    </button>
  );

  return (
    <div className="min-h-screen bg-[rgb(89,156,173)] text-slate-900">
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-4 py-8 sm:px-6 lg:px-8">
        <section className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-4">
            <p className="text-sm font-medium uppercase tracking-[0.16em] text-teal-700">Медиагалерея клиники</p>
            <h1 className="text-3xl font-semibold leading-tight sm:text-4xl">Клиника челюстно-лицевой реабилитации АВАЛОН</h1>
            <p className="max-w-3xl text-slate-700">
              Добавляйте изображения, меняйте порядок, запускайте полноэкранный просмотр с автоматическим переключением и прикрепляйте ссылки для перехода на сайты.
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-xl border border-cyan-100 bg-white/80 p-4 shadow-sm backdrop-blur sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center justify-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-500">
              {isLoadingFiles ? "Загрузка..." : "Добавить изображения"}
              <input type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" multiple className="hidden" onChange={handleAddImages} />
            </label>

            <button
              type="button"
              onClick={() => {
                setSelectedIndex((current) => current ?? 0);
                setClosePressCount(0);
              }}
              disabled={!hasImages}
              className="rounded-md bg-slate-100 px-4 py-2 text-sm font-medium text-slate-900 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              Полноэкранный просмотр
            </button>

            <button
              type="button"
              onClick={handleDeleteAll}
              disabled={!hasImages}
              className="rounded-md bg-rose-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Удалить все
            </button>

            <label className="flex items-center gap-2 text-sm text-slate-700">
              Интервал смены
              <select
                value={autoSwitchMs}
                onChange={(event) => {
                  const nextAutoSwitchMs = Number(event.target.value);
                  setAutoSwitchMs(nextAutoSwitchMs);
                  persistSettingsImmediately({ autoSwitchMs: nextAutoSwitchMs });
                }}
                className="rounded border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900 outline-none ring-cyan-500 transition focus:ring"
              >
                {INTERVAL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 text-sm text-slate-700">
              В полноэкранном режиме
              <select
                value={fullscreenBatchSize}
                onChange={(event) => {
                  const nextBatch = Number(event.target.value) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
                  setFullscreenBatchSize(nextBatch);
                  persistSettingsImmediately({ fullscreenBatchSize: nextBatch });
                }}
                className="rounded border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900 outline-none ring-cyan-500 transition focus:ring"
              >
                <option value={1}>1 картинка</option>
                <option value={2}>2 картинки</option>
                <option value={3}>3 картинки</option>
                <option value={4}>4 картинки</option>
                <option value={5}>5 картинок</option>
                <option value={6}>6 картинок</option>
                <option value={7}>7 картинок</option>
                <option value={8}>8 картинок</option>
                <option value={9}>9 картинок</option>
              </select>
            </label>

          </div>

          <p className="text-sm font-medium text-slate-700">Всего изображений: {images.length}</p>
        </section>

        {error && <p className="text-sm text-rose-400">{error}</p>}

        {!hasImages && (
          <section className="rounded-xl border border-dashed border-cyan-200 bg-white/60 py-16 text-center text-slate-500">
            Загрузите изображения, чтобы начать просмотр.
          </section>
        )}

        {hasImages && (
          <section className="flex flex-col gap-5">
            {images.map((image, index) => (
              <article
                key={image.id}
                className="space-y-3 rounded-xl border border-cyan-100 bg-white/80 p-4 shadow-sm transition hover:shadow-md"
              >
                <button
                  type="button"
                  className="group relative block aspect-[4/3] w-full max-w-[12rem] overflow-hidden rounded-lg border border-cyan-100 bg-white"
                  onClick={() => {
                    setSelectedIndex(index);
                    setClosePressCount(0);
                  }}
                >
                  <img
                    src={image.src}
                    alt={image.name}
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                </button>
                <p className="truncate text-sm font-medium text-slate-700" title={image.name}>
                  {image.name}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="rounded bg-blue-700 px-3 py-1 text-xs font-medium text-white transition hover:bg-blue-600"
                    onClick={() => handleMove(index, "up")}
                  >
                    Вверх
                  </button>
                  <button
                    type="button"
                    className="rounded bg-blue-700 px-3 py-1 text-xs font-medium text-white transition hover:bg-blue-600"
                    onClick={() => handleMove(index, "down")}
                  >
                    Вниз
                  </button>
                  <button
                    type="button"
                    className="rounded bg-rose-900 px-3 py-1 text-xs text-rose-100 transition hover:bg-rose-800"
                    onClick={() => handleDelete(index)}
                  >
                    Удалить
                  </button>
                </div>
                <input
                  type="url"
                  placeholder="Ссылка для перехода (https://...)"
                  value={image.link}
                  onChange={(event) => updateLink(index, event.target.value)}
                  onBlur={(event) => {
                    const normalizedUrl = normalizeUrl(event.target.value);
                    if (normalizedUrl) {
                      updateLink(index, normalizedUrl);
                    }
                  }}
                  className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none ring-cyan-500 transition focus:ring"
                />
              </article>
            ))}
          </section>
        )}
      </main>

      {selectedImage && (
        <div className="fixed inset-0 z-50 bg-slate-800 p-2 sm:p-4">
          <div className="flex h-full flex-col gap-2">
            <div className="flex items-center justify-between text-sm text-slate-700">
              <span />
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setClosePressCount((current) => {
                      const next = current + 1;
                      if (next >= 10) {
                        setSelectedIndex(null);
                        setBrowserUrl(null);
                        return 0;
                      }
                      return next;
                    });
                  }}
                  className="h-8 w-16 rounded bg-transparent text-transparent opacity-0"
                >
                  Закрыть
                </button>
              </div>
            </div>

            {fullscreenBatchSize === 1 ? (
              <div
                role="button"
                tabIndex={0}
                className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
                onTouchStart={handleTouchStart}
                onTouchEnd={handleTouchEnd}
                onClick={() => {
                  if (skipTapOpenRef.current) {
                    skipTapOpenRef.current = false;
                    return;
                  }
                  if (selectedImage.link.trim()) {
                    openImageLink(selectedImage.link);
                  } else {
                    setError("Для этого изображения не добавлена ссылка.");
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    if (selectedImage.link.trim()) {
                      openImageLink(selectedImage.link);
                    } else {
                      setError("Для этого изображения не добавлена ссылка.");
                    }
                  }
                }}
              >
                <img
                  src={selectedImage.src}
                  alt={selectedImage.name}
                  className="max-h-[85vh] w-full rounded-2xl object-contain transition duration-300"
                />

                <button
                  type="button"
                  aria-label="Предыдущее изображение"
                  className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-teal-800/80 px-3 py-2 text-xl text-white transition hover:bg-teal-700"
                  onClick={(event) => {
                    event.stopPropagation();
                    goToPrev();
                  }}
                >
                  ←
                </button>

                <button
                  type="button"
                  aria-label="Следующее изображение"
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-teal-800/80 px-3 py-2 text-xl text-white transition hover:bg-teal-700"
                  onClick={(event) => {
                    event.stopPropagation();
                    goToNext();
                  }}
                >
                  →
                </button>
              </div>
            ) : (
              <div
                className="relative min-h-0 flex-1"
                onTouchStart={handleTouchStart}
                onTouchEnd={handleTouchEnd}
              >
                {useCenteredOddLowerRow ? (
                  <div className="flex h-full w-full flex-col gap-y-[3mm] p-[3mm]">
                    <div
                      className="grid min-h-0 flex-1 gap-x-[3mm]"
                      style={{ gridTemplateColumns: `repeat(${topRowCount}, minmax(0, 1fr))` }}
                    >
                      {topRowImages.map((image) => renderFullscreenTile(image))}
                    </div>
                    <div
                      className="flex min-h-0 flex-1 justify-center gap-x-[3mm]"
                      style={{
                        paddingLeft: `calc((100% - ((100% - ${(topRowCount - 1) * 3}mm) / ${topRowCount} * ${bottomRowImages.length} + ${(Math.max(bottomRowImages.length - 1, 0) * 3)}mm)) / 2)`,
                        paddingRight: `calc((100% - ((100% - ${(topRowCount - 1) * 3}mm) / ${topRowCount} * ${bottomRowImages.length} + ${(Math.max(bottomRowImages.length - 1, 0) * 3)}mm)) / 2)`,
                      }}
                    >
                      {bottomRowImages.map((image) => renderFullscreenTile(image))}
                    </div>
                  </div>
                ) : (
                  <div className={`grid h-full w-full gap-x-[3mm] gap-y-[3mm] p-[3mm] ${multiImageGridClass}`}>
                    {visibleFullscreenImages.map((image) => renderFullscreenTile(image))}
                  </div>
                )}

                <button
                  type="button"
                  aria-label="Предыдущие изображения"
                  className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-teal-800/80 px-3 py-2 text-xl text-white transition hover:bg-teal-700"
                  onClick={goToPrev}
                >
                  ←
                </button>

                <button
                  type="button"
                  aria-label="Следующие изображения"
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-teal-800/80 px-3 py-2 text-xl text-white transition hover:bg-teal-700"
                  onClick={goToNext}
                >
                  →
                </button>
              </div>
            )}

            <p className="rounded bg-black/15 px-3 py-2 text-center text-base font-medium text-white sm:text-lg">
              Хотите получить дополнительную информацию, нажмите на изображение.
            </p>

          </div>
        </div>
      )}

      {browserUrl && (
        <div className="fixed inset-0 z-[60] flex flex-col bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 text-sm text-slate-700">
            <p className="truncate text-transparent select-none">{browserUrl}</p>
            <button
              type="button"
              className="rounded bg-[rgb(89,156,173)] px-3 py-1 text-white"
              onClick={() => setBrowserUrl(null)}
            >
              Назад
            </button>
          </div>
          <iframe
            title="Встроенный просмотр сайта"
            src={browserUrl}
            className="h-full w-full"
            sandbox="allow-forms allow-modals allow-popups allow-presentation allow-same-origin allow-scripts"
          />
        </div>
      )}
    </div>
  );
}
