export function plainText(markup) {
  return markup.replace(/<\/?(?:b|i|strong|em)>/gi, "");
}

export function markupFor(styles, field, text) {
  const style = styles.find((style) => style.field === field && style.text === text) ??
    styles.find((style) => style.field === undefined && style.text === text);
  return style?.markup ?? text;
}

export function mapAbilityText(abilities, map) {
  if (!abilities) return abilities;
  switch (abilities.kind) {
    case "planeswalker":
      return { ...abilities, loyaltyAbilities: abilities.loyaltyAbilities.map((ability, i) =>
        ({ ...ability, text: map(`loyaltyAbilities.${i}.text`, ability.text) })) };
    case "saga":
      return { ...abilities, chapters: abilities.chapters.map((chapter, i) =>
        ({ ...chapter, text: map(`chapters.${i}.text`, chapter.text) })) };
    case "class":
      return { ...abilities, classLevels: abilities.classLevels.map((level, i) =>
        ({ ...level, text: map(`classLevels.${i}.text`, level.text) })) };
    case "leveler":
      return { ...abilities, creatureLevels: abilities.creatureLevels.map((level, i) =>
        ({ ...level, rulesText: map(`creatureLevels.${i}.rulesText`, level.rulesText) })) };
    case "case":
      return { ...abilities, caseConditions: {
        toSolve: map("caseConditions.toSolve", abilities.caseConditions.toSolve),
        solved: map("caseConditions.solved", abilities.caseConditions.solved),
      } };
    default:
      return abilities;
  }
}
