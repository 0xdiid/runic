import { EntityTag } from "./entity/EntityTag";

export interface SceneLoc {
    sourceKey?: string;
    tag: EntityTag;
    flags: number;
    x: number;
    y: number;
    height: number;
}
