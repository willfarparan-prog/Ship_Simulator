// ---------------------------------------------------------------------------
// The only maths the simulation core (src/sim/) borrows from Three.js: plain
// vector, quaternion and angle types. Nothing in src/sim/ draws anything or
// touches a scene, a material or the GPU; this file is the one place that
// ties it to a library, so a port swaps these for the engine's own types.
//
// Porting notes (Unreal):
//   Vector3     -> FVector (double)
//   Quaternion  -> FQuat
//   Euler 'YXZ' -> FRotator (yaw, pitch, roll)
//   Units: the sim works in metres, kilograms, seconds; Unreal in centimetres.
//   Axes:  the sim is right-handed, Y up, with the bow toward -Z in the body
//          frame. Unreal is left-handed, Z up, X forward. Convert at the
//          boundary only (see sim/README.md), never inside the physics.
// ---------------------------------------------------------------------------

export { Vector3, Quaternion, Euler, Matrix4, MathUtils } from 'three';
