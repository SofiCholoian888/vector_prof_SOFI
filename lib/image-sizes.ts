/**
 * FE-09: натуральные размеры ассетов для next/image.
 *
 * Размеры маскотов и сюжетных WebP взяты из заголовков файлов.
 * Портреты каталога используют next/image fill с размерами контейнера.
 * Файл генерируется скриптом `npm run images:sizes`.
 */
export type ImageSize = { width: number; height: number };

export const IMAGE_SIZES: Record<string, ImageSize> = {
  "/assets/mascots/leshii/leshii_alternative.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_checklist.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_compass_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_confused.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_doubt.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_empty.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_encourage.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_focus.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_gesture.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_goal.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_idea.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_map.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_reading.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_recover.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_surprise.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_telescope.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_thinking.png": { width: 114, height: 128 },
  "/assets/mascots/leshii/leshii_wait.webp": { width: 512, height: 512 },
  "/assets/mascots/leshii/leshii_wave_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_wink_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/snegurochka/snegurochka_alternative.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_celebrate.png": { width: 1182, height: 1331 },
  "/assets/mascots/snegurochka/snegurochka_checkpoint.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_confused.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_curious.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_empty.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_goal.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_greet_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/snegurochka/snegurochka_idea_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/snegurochka/snegurochka_lie_laptop.png": { width: 1536, height: 1024 },
  "/assets/mascots/snegurochka/snegurochka_pointing.png": { width: 1199, height: 1312 },
  "/assets/mascots/snegurochka/snegurochka_recover.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_sit_notebook.png": { width: 1199, height: 1312 },
  "/assets/mascots/snegurochka/snegurochka_support.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_tablet.png": { width: 1254, height: 1254 },
  "/assets/mascots/snegurochka/snegurochka_thinking.png": { width: 1199, height: 1312 },
  "/assets/mascots/snegurochka/snegurochka_unsure.webp": { width: 512, height: 512 },
  "/assets/mascots/snegurochka/snegurochka_wait.webp": { width: 512, height: 512 },
  "/assets/vector-stories/after-school.webp": { width: 960, height: 640 },
  "/assets/vector-stories/build-your-route.webp": { width: 960, height: 640 },
  "/assets/vector-stories/education-program.webp": { width: 960, height: 640 },
  "/assets/vector-stories/investigate-a-profession.webp": { width: 960, height: 640 },
  "/assets/vector-stories/self-guided-project.webp": { width: 960, height: 640 },
  "/assets/vector-stories/try-a-profession.webp": { width: 960, height: 640 },
  "/assets/vector-stories/workshop-conversation.webp": { width: 960, height: 640 },
};

export function imageSize(src: string): ImageSize {
  const known = IMAGE_SIZES[src];
  if (known) return known;
  // Неизвестный ассет: не ломаем вёрстку, отдаём квадрат по умолчанию.
  return { width: 512, height: 512 };
}
