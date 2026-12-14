// This evidence belongs to a pinned, publicly readable candidate, not the current deployment.
const verifiedCommit = "19d33bb3b12609faef1976c6db665608b8db305a";
const github = "https://github.com/SamDerden/vector_prof";
const source = `${github}/blob/${verifiedCommit}`;

export const demoHref = "/?demo=1&from=about";
export const demoReturnHref = "/about#user-journey";

export const evidence = {
  date: "13 декабря 2026 года",
  sha: verifiedCommit.slice(0, 7),
  commit: `${github}/commit/${verifiedCommit}`,
  review: `${github}/pull/64/checks`,
  e2e: `${github}/actions/runs/49108127080`,
  portability: `${github}/actions/runs/49108127093`,
  postgres: `${github}/actions/runs/49108127110`,
  publicCheck: `${github}/actions/runs/49108127073`,
  latestReview: `${github}/blob/0b67e8c0536b9adbbd36b587f1e22c149232b07f/docs/VECTOR-FINAL-ACCEPTANCE-2026-12-13.md`,
  catalog: `${source}/backend/data/export/navigator.json`,
  diagnostics: `${source}/app/how-it-works/diagnostic-bands.ts`,
  ages: `${source}/lib/age-view.ts`,
  capacity: `${source}/docs/performance-2026-12-01/README.md`,
  report: `${source}/docs/RELEASE-BLOCKERS-2026-12-13.md`,
  architecture: `${source}/compose.yml`,
  pipeline: `${source}/backend/lib/sofi-pipeline.ts`,
  route: `${source}/backend/migrations/025_personal_route_owners.sql`,
  safety: `${source}/docs/ood-release-gates.md`,
};

export const sections = {
  purpose: "Задача проекта",
  "user-journey": "Путь школьника",
  architecture: "Архитектура",
  recommendations: "Как работает ИИ",
  data: "Каталог и маршрут",
  safety: "Мастерская и безопасность",
  testing: "Испытания и готовность",
  team: "Команда и вопросы",
};

export const questions = [
  {
    question: "Какую задачу заказчика решает сервис?",
    answer: "Школьник получает конкретные следующие шаги в регионе. Результат диагностики связан с занятиями, пробами и программами, которые можно изучить и сохранить в маршрут.",
    href: "#purpose",
    link: "Задача проекта",
  },
  {
    question: "Зачем нужна очередь и сколько пользователей поддерживает система?",
    answer: "Очередь освобождает браузер от ожидания одного длинного запроса и позволяет восстановить задачу. На стенде проверены 20 выполняемых задач и 180 ожидающих. Отдельный замер на 500 клиентах охватывал чтение API. Ёмкость рабочего шлюза и полного пользовательского сценария требует отдельного прогона.",
    href: "#testing",
    link: "Условия и результаты замеров",
  },
  {
    question: "Откуда берутся профессии и образовательные возможности?",
    answer: "Их связывает версионированный региональный каталог. У записи есть источник и место в справочнике. Кандидаты на публикацию проходят проверку отдельно от действующей версии каталога.",
    href: "#data",
    link: "Связи каталога",
  },
  {
    question: "Что происходит при недоступности ИИ?",
    answer: "Если доступен резервный режим, сервис показывает подбор по каталогу и обозначает режим работы. В мастерской при сбое сервис сообщает, что ответ недоступен, и предлагает повторить действие. Демо проходит по отдельному сценарию с учебными профилями.",
    href: "#recommendations",
    link: "Режимы рекомендаций",
  },
  {
    question: "Что сохраняется после обновления и повторного входа?",
    answer: "Можно продолжить сохранённую диагностику или генерацию. Аккаунт объединяет сохранения и прогресс из привязанных диагностик. В PDF общий план сочетается с результатами той диагностики, из которой открыт отчёт.",
    href: "#data",
    link: "Как хранится маршрут",
  },
  {
    question: "Как проверяется безопасность для школьников?",
    answer: "На стенде проверены возрастные правила, разделение данных аккаунтов и реакции мастерской на вопросы вне темы. Для применения экспериментального классификатора как обязательного фильтра требуется отдельная приёмка.",
    href: "#safety",
    link: "Что проверяет мастерская",
  },
  {
    question: "Что можно показать сейчас и когда возможен пилот?",
    answer: "Сценарий защиты доступен в изолированной сборке с синтетическими данными. Для школьного пилота и эксплуатации нужны доступная площадка и сквозные проверки рабочих интеграций.",
    href: "#testing",
    link: "Критерии готовности",
  },
];
