/** What a client can tick in « Votre cuisine »: the batch cooker sees what to bring. */
export const KITCHEN_EQUIPMENT = [
  { code: 'oven', label: 'Four' },
  { code: 'hob', label: 'Plaques' },
  { code: 'microwave', label: 'Micro-ondes' },
  { code: 'blender', label: 'Robot ou mixeur' },
  { code: 'freezer', label: 'Congélateur' },
  { code: 'containers', label: 'Boîtes de conservation' },
] as const;

export type KitchenCode = (typeof KITCHEN_EQUIPMENT)[number]['code'];
export const KITCHEN_CODES = KITCHEN_EQUIPMENT.map((item) => item.code);

/**
 * The kitchen as a batch cooker reads it. `null` when the client never said: an oven
 * nobody ticked is then unknown, not missing.
 */
export function kitchenView(profile: {
  kitchenEquipment: string[];
  kitchenEquipmentAt: Date | null;
}) {
  if (!profile.kitchenEquipmentAt) return null;
  const has = new Set(profile.kitchenEquipment);
  return KITCHEN_EQUIPMENT.map(({ code, label }) => ({
    code,
    label,
    available: has.has(code),
  }));
}
