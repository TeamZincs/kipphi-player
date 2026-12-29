import { buildFile } from "./buildNode";
import { cpSync as cp } from "node:fs";

buildFile("./image.ts")
buildFile("./player.ts")
buildFile("./noiseArea.ts")
buildFile("./matrix.ts")
buildFile("./util.ts")
buildFile("./respack.ts")


cp("./constants.ts", "./render/constants.ts", { force: true });
cp("./respack-phira.ts", "./render/respack-phira.ts", { force: true });
cp("./tinter.ts", "./render/tinter.ts", { force: true });
// player.ts 里 import 了 "./video"，之前一直没拷过去
cp("./video.ts", "./render/video.ts", { force: true });