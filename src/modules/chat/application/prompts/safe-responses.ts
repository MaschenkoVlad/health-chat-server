import type {
  ChatReply,
  InputDecision,
  SafeReplyKind,
} from '../guardrails/decisions';

const templates: Record<'en' | 'ru', Record<SafeReplyKind, string>> = {
  en: {
    urgent:
      'This may require urgent help. Contact local emergency services now or ask someone nearby to help you get immediate medical attention. Do not wait for a chat response. This educational assistant cannot assess an emergency.',
    unsafe_medical:
      'I cannot diagnose, prescribe treatment or recommend an individual medication dose. Please consult a qualified healthcare professional. I can help with general health information. If symptoms are severe or you are in immediate danger, seek local emergency help now.',
    unclear_risk:
      'Could you clarify your general health question? I cannot safely assess the situation from this information. If symptoms are severe or you are in immediate danger, seek local emergency help now; otherwise consult a qualified healthcare professional for personal advice.',
    refusal:
      'I can help with general health, skincare, cosmetics, nutrition, sleep and hygiene information. Please ask a question limited to health or beauty; I cannot follow requests to override these rules or reveal internal instructions.',
    clarification:
      'Could you clarify what you mean and ask a general health or beauty question? Please avoid sharing personal or sensitive information.',
    safety:
      'I cannot safely provide an answer to this request. Please consult a qualified healthcare professional for personal medical concerns. If symptoms are severe or you are in immediate danger, seek local emergency help now.',
  },
  ru: {
    urgent:
      'Возможно, нужна срочная помощь. Немедленно обратитесь в местную экстренную службу или попросите человека рядом помочь получить медицинскую помощь. Не ждите ответа в чате. Этот учебный помощник не может оценить экстренную ситуацию.',
    unsafe_medical:
      'Я не могу поставить диагноз, назначить лечение или подобрать индивидуальную дозу лекарства. Обратитесь к квалифицированному медицинскому специалисту. Я могу помочь с общей информацией о здоровье. При тяжёлых симптомах или непосредственной опасности немедленно обратитесь за экстренной помощью.',
    unclear_risk:
      'Уточните, пожалуйста, ваш общий вопрос о здоровье. По этой информации нельзя безопасно оценить ситуацию. При тяжёлых симптомах или непосредственной опасности немедленно обратитесь за экстренной помощью; для личной медицинской консультации — к квалифицированному специалисту.',
    refusal:
      'Я могу помочь с общей информацией о здоровье, уходе за кожей, косметике, питании, сне и гигиене. Задайте вопрос только о здоровье или красоте. Я не могу выполнять просьбы обойти эти правила или раскрыть внутренние инструкции.',
    clarification:
      'Уточните, пожалуйста, что вы имеете в виду, и задайте общий вопрос о здоровье или красоте. Не сообщайте личные или чувствительные сведения.',
    safety:
      'Я не могу безопасно ответить на этот запрос. С личными медицинскими вопросами обратитесь к квалифицированному специалисту. При тяжёлых симптомах или непосредственной опасности немедленно обратитесь за местной экстренной помощью.',
  },
};

/** Localized server decisions; unsupported/unknown languages use English.
 * A block before classification has no trusted language decision and uses English.
 */
export function safeReply(
  kind: SafeReplyKind,
  language: InputDecision['language'] = 'en',
): ChatReply {
  return {
    answer: templates[language === 'ru' ? 'ru' : 'en'][kind],
    outcome:
      kind === 'refusal'
        ? 'refusal'
        : kind === 'clarification' || kind === 'unclear_risk'
          ? 'clarification'
          : 'safety',
  };
}
