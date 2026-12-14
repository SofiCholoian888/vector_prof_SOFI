import { bvbScaleLabels } from "../ai/bvb-import.ts";
import type { PreparedBvbProfile } from "../ai/bvb-profile-adapter.ts";
import { INTEREST_KEYS, type InterestKey } from "./contract.ts";

const activities: Record<InterestKey, string> = {
  technology: "Выбери знакомое устройство. Найди схему его работы и объясни своими словами, за что отвечают основные части.",
  nature: "Понаблюдай за растением во дворе или дома. Запиши, какие условия ему помогают, и придумай способ проверить одно наблюдение.",
  creativity: "Придумай два варианта афиши для школьного события. Покажи их знакомому и спроси, какой вариант понятнее и почему.",
  communication: "Подготовь три вопроса о занятии, которое тебе интересно. Возьми короткое интервью у знакомого и запиши, что тебя удивило.",
  business: "Выбери идею для школьного события. Составь список необходимых материалов и реши, какие расходы можно сократить.",
  helping: "Сделай короткую инструкцию для задачи, с которой одноклассники часто просят помощи. Попроси кого-нибудь проверить, понятны ли шаги.",
  information: "Выбери вопрос, который тебя интересует. Сравни ответы из двух открытых источников и отметь, чем каждый подтверждает свой вывод.",
  science: "Выбери простое явление, например таяние льда. Придумай, как сравнить два условия, меняя только один параметр, и запиши наблюдения.",
  craft: "Сделай из бумаги две конструкции для одной задачи, например подставки для карандаша. Сравни, какая устойчивее и почему.",
  protection: "Возьми общедоступный план эвакуации школьного здания. Найди два пути к выходу и проверь, какие знаки помогут ориентироваться.",
};

export function buildBvbPreliminaryResult(profile: PreparedBvbProfile, unreadLearningProfile: string) {
  const highlighted = new Set(profile.evidence.flatMap((item) =>
    item.source === "bvb_pdf" && item.group === "interests" && item.highlighted ? [item.ref] : []));
  const leading = INTEREST_KEYS.filter((key) => highlighted.has(`bvb:interests.${key}`))
    .sort((left, right) => (profile.source.interests[right] ?? 0) - (profile.source.interests[left] ?? 0));
  const selectedActivities = [...new Set(profile.clarifications
    .filter(({ questionId }) => questionId === "agent_q1_likes" || questionId === "agent_q3_tasks")
    .flatMap(({ selected }) => selected.filter(({ value }) => value !== "other" && value !== "none")
      .map(({ label }) => label)))];
  const topic = leading[0];
  return {
    unreadLearningProfile,
    reportInterests: leading.map((key) => bvbScaleLabels.interests[key]),
    selectedActivities,
    nextStep: topic
      ? activities[topic]
      : "Выбери одно занятие, которое хочется попробовать. Удели ему пятнадцать минут и запиши, что увлекло и что хотелось бы сделать дальше.",
  };
}
