export declare const placementSlots: readonly ["thirdperson_righthand", "firstperson_righthand", "gui", "head", "ground", "fixed", "thirdperson_lefthand", "firstperson_lefthand"];
export type PlacementSlot = typeof placementSlots[number];
export declare const wearableSlots: readonly ['back', 'chest'];
export type WearableSlot = typeof wearableSlots[number];
export declare const fittingAnchors: Record<WearableSlot, Triple>;
export type PreviewSlot = PlacementSlot | WearableSlot;
export declare const fittingViews: Record<'oblique' | 'rear' | 'left' | 'right' | 'front', string>;
export type FittingView = keyof typeof fittingViews;
export declare function isWearableSlot(key: unknown): key is WearableSlot;
export type Triple = [number, number, number];
export type Pose = {
    rotation: Triple;
    translation: Triple;
    scale: Triple;
};
export type SlotChanges = Partial<Record<PreviewSlot, Pose>>;
export type PlacementState = {
    baseline: string;
    slots: Partial<Record<PreviewSlot, Partial<Pose>>>;
    file: string;
};
export type PlacementEdit = {
    baseline: string;
    wearableBaseline?: string;
    slots: SlotChanges;
};
export declare const identity: Pose;
export declare const slotNames: Record<PreviewSlot, string>;
export declare const limits: {
    readonly rotation: readonly [-360, 360];
    readonly translation: readonly [-80, 80];
    readonly scale: readonly [-4, 4];
};
export declare function isPlacementSlot(key: string): key is PlacementSlot;
export declare function checkChanges(value: unknown): asserts value is SlotChanges;
export declare function slotPose(slots: PlacementState['slots'], slot: PreviewSlot): Pose;
export declare const builtinParents: Record<string, PlacementState['slots']>;
