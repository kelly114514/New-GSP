/** 对外求值入口。页面求值、增量更新和拖动工作线程共用同一套算法。 */
export { type Shape, type Status, type Result, type Results, tableCellOf, type EvalCtx, isPt, isLine, isCirc, qOf, arcShape, angleMeasure, systemUnit, toSys, fromSys } from './evaluation/values';
export { evaluatePage, evaluateTargets } from './evaluation/page';
export { BISECTOR_PARAMETER_SCALE, pathPointAt, polyPerimeterPoint, polygonEdgeAt, motionPathParameter, isAxisLine, pathUsesPixelDistance, projectOnPath, projectToPath } from './evaluation/path';
export { ITER_MAX_DEPTH, ITER_MAX_MULTI_STATES } from './evaluation/iteration';
export { evalFunction, evaluateExpression, functionExpression } from './evaluation/functions';
export { findCurveIntersections, intersectionProbe } from './evaluation/intersection';
export { viewParamRange, initialPlotDomain } from './evaluation/plot';
export { usesX } from './expr';
