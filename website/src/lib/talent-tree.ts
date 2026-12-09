export type TalentTreeNodeSelection = {
  entity_id: string | null;
  selection_ids?: string[];
};

export function isTalentTreeNodeSelected(
  node: TalentTreeNodeSelection,
  selectedEntityIds: ReadonlySet<string>,
): boolean {
  const selectionIds = node.selection_ids ?? (node.entity_id ? [node.entity_id] : []);
  return selectionIds.some((id) => selectedEntityIds.has(id));
}

/** Tree DAG ids a build shows: its class tree, plus the stimm tree when a hive scum build picks stimms. */
export function talentTreeIds(classDomain: string, selectedEntityIds: Iterable<string>): string[] {
  const ids = [classDomain];
  if (classDomain === "hive_scum" && hasBrokerStimmSelections(selectedEntityIds)) ids.push("hive_scum-stimm");
  return ids;
}

function hasBrokerStimmSelections(selectedEntityIds: Iterable<string>): boolean {
  for (const entityId of selectedEntityIds) {
    if (entityId.startsWith("hive_scum.talent.broker_stimm_")) return true;
  }
  return false;
}
