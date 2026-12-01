/**
 * FE-09: натуральные размеры ассетов для next/image.
 *
 * Динамические картинки (иллюстрации профессий, маскоты) нельзя описать
 * статическими width/height в JSX, а без них next/image не может построить
 * srcset и убрать сдвиг макета (CLS). Размеры сняты из заголовков PNG.
 * Файл генерируется скриптом `npm run images:sizes`.
 */
export type ImageSize = { width: number; height: number };

export const IMAGE_SIZES: Record<string, ImageSize> = {
  "/assets/mascots/leshii/leshii_camera.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_checklist.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_compass_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_full.png": { width: 1024, height: 1536 },
  "/assets/mascots/leshii/leshii_gesture.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_hiking_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_jumping_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_map.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_meditate.png": { width: 1199, height: 1312 },
  "/assets/mascots/leshii/leshii_reading.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_sit_book.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_telescope_left.png": { width: 1254, height: 1254 },
  "/assets/mascots/leshii/leshii_thinking.png": { width: 114, height: 128 },
  "/assets/mascots/leshii/leshii_wave_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/leshii/leshii_wink_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/snegurochka/snegurochka_celebrate.png": { width: 1182, height: 1331 },
  "/assets/mascots/snegurochka/snegurochka_full.png": { width: 1024, height: 1536 },
  "/assets/mascots/snegurochka/snegurochka_greet_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/snegurochka/snegurochka_hug_book.png": { width: 116, height: 174 },
  "/assets/mascots/snegurochka/snegurochka_idea_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/snegurochka/snegurochka_lie_laptop.png": { width: 1536, height: 1024 },
  "/assets/mascots/snegurochka/snegurochka_map.png": { width: 1254, height: 1254 },
  "/assets/mascots/snegurochka/snegurochka_player_earphones_left.png": { width: 1312, height: 1199 },
  "/assets/mascots/snegurochka/snegurochka_pointing.png": { width: 1199, height: 1312 },
  "/assets/mascots/snegurochka/snegurochka_reading.png": { width: 1254, height: 1254 },
  "/assets/mascots/snegurochka/snegurochka_sit_notebook.png": { width: 1199, height: 1312 },
  "/assets/mascots/snegurochka/snegurochka_surprised.png": { width: 1254, height: 1254 },
  "/assets/mascots/snegurochka/snegurochka_tablet.png": { width: 1254, height: 1254 },
  "/assets/mascots/snegurochka/snegurochka_thinking.png": { width: 1199, height: 1312 },
  "/assets/mascots/snegurochka/snegurochka_walk.png": { width: 1024, height: 1536 },
  "/assets/professions/016_лаборант.png": { width: 896, height: 1200 },
  "/assets/professions/017_психолог.png": { width: 896, height: 1200 },
  "/assets/professions/018_учитель.png": { width: 843, height: 1264 },
  "/assets/professions/019_воспитатель.png": { width: 896, height: 1200 },
  "/assets/professions/020_UXUI-дизайнер.png": { width: 896, height: 1200 },
  "/assets/professions/021_графический-дизайнер.png": { width: 896, height: 1200 },
  "/assets/professions/022_маркетолог.png": { width: 896, height: 1200 },
  "/assets/professions/023_предприниматель.png": { width: 896, height: 1200 },
  "/assets/professions/024_бухгалтер.png": { width: 896, height: 1200 },
  "/assets/professions/025_финансовый-аналитик.png": { width: 896, height: 1200 },
  "/assets/professions/026_химик-технолог.png": { width: 896, height: 1200 },
  "/assets/professions/027_ветеринарный-врач.png": { width: 896, height: 1200 },
  "/assets/professions/028_агроном-эколог.png": { width: 896, height: 1200 },
  "/assets/professions/029_журналист-медиа-специалист.png": { width: 896, height: 1200 },
  "/assets/professions/030_специалист-по-охране-труда.png": { width: 896, height: 1200 },
  "/assets/professions/IMG_3688.png": { width: 1199, height: 1312 },
  "/assets/professions/Врач-терапевт.png": { width: 1024, height: 1536 },
  "/assets/professions/Инженер-робототехник.png": { width: 1024, height: 1536 },
  "/assets/professions/Медсестра.png": { width: 1024, height: 1536 },
  "/assets/professions/Сисадмин.png": { width: 1254, height: 1254 },
  "/assets/professions/Специалист по кибербезопасности.png": { width: 1024, height: 1536 },
  "/assets/professions/Стоматолог.png": { width: 1024, height: 1536 },
  "/assets/professions/Тестировщик (QA).png": { width: 1254, height: 1254 },
  "/assets/professions/Фармацевт.png": { width: 1024, height: 1536 },
  "/assets/professions/аналитик данных.png": { width: 941, height: 1672 },
  "/assets/professions/инженер конструктор.png": { width: 941, height: 1672 },
  "/assets/professions/инженер механик.png": { width: 1122, height: 1402 },
  "/assets/professions/операторы чпу.png": { width: 1199, height: 1312 },
  "/assets/professions/разработчик по.png": { width: 941, height: 1672 },
  "/assets/professions/электромонтер.png": { width: 1199, height: 1312 },
};

export function imageSize(src: string): ImageSize {
  const known = IMAGE_SIZES[src];
  if (known) return known;
  // Неизвестный ассет: не ломаем вёрстку, отдаём квадрат по умолчанию.
  return { width: 512, height: 512 };
}
