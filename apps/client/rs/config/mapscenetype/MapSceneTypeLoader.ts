import { Archive } from "../../cache/Archive";
import { CacheInfo } from "@runic/cache/CacheInfo";
import { ArchiveTypeLoader } from "../TypeLoader";
import { MapSceneType } from "./MapSceneType";

export class MapSceneTypeLoader extends ArchiveTypeLoader<MapSceneType> {
    constructor(cacheInfo: CacheInfo, archive: Archive) {
        super(MapSceneType, cacheInfo, archive);
    }
}
