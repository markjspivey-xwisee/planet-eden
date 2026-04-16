// airship.js - Flyable airship for touring the Planet Eden globe
// Player-controllable blimp with great-circle movement on the spherical planet.

import * as THREE from 'three';

const PLANET_RADIUS = 50;

// Keys that the airship consumes when active so other systems don't react to them.
const CAPTURED_KEYS = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD',
    'Space', 'ShiftLeft', 'ShiftRight',
    'KeyQ', 'KeyE'
]);

export class Airship {
    constructor(scene, camera, controls) {
        this.scene = scene;
        this.camera = camera;
        this.controls = controls;

        this.active = false;

        // Spherical state: a unit direction vector + altitude above mean surface
        this.direction = new THREE.Vector3(0, 1, 0);
        this.altitude = 22;
        this.altitudeMin = 14;   // Clear highest mountains (~9 units of terrain)
        this.altitudeMax = 90;

        // Movement state
        this.heading = 0;        // Yaw in local tangent plane (radians)
        this.speed = 0;          // Angular speed along great circle (rad/s)
        this.maxSpeed = 0.35;
        this.acceleration = 0.55;
        this.turnSpeed = 1.1;    // rad/s
        this.ascendSpeed = 14;   // units/s

        // Animation helpers
        this.propellerSpin = 0;
        this.bobPhase = 0;

        // Camera state
        this.savedCameraUp = new THREE.Vector3(0, 1, 0);
        this.savedCameraPos = new THREE.Vector3();

        // Input
        this.keys = Object.create(null);

        this.mesh = this._buildMesh();
        this.mesh.visible = false;
        this.scene.add(this.mesh);

        this._installInput();
        this._buildHUD();
    }

    // ------------------------------------------------------------------
    // Mesh construction
    // ------------------------------------------------------------------
    _buildMesh() {
        const group = new THREE.Group();
        group.name = 'Airship';

        // Envelope (elongated balloon)
        const envelope = new THREE.Mesh(
            new THREE.SphereGeometry(3, 32, 20),
            new THREE.MeshStandardMaterial({
                color: 0xc85a3a,
                roughness: 0.55,
                metalness: 0.05
            })
        );
        envelope.scale.set(1.9, 0.7, 0.7);
        envelope.position.y = 1.8;
        envelope.castShadow = true;
        envelope.receiveShadow = true;
        group.add(envelope);

        // Cream belly stripe for readability
        const stripe = new THREE.Mesh(
            new THREE.SphereGeometry(3.02, 32, 20),
            new THREE.MeshStandardMaterial({
                color: 0xf5e4c3,
                roughness: 0.7,
                side: THREE.DoubleSide,
                transparent: true,
                opacity: 0.0  // invisible base - we only show the ring via clipping
            })
        );
        stripe.scale.copy(envelope.scale);
        stripe.position.copy(envelope.position);
        // Simple visible mid-band via torus instead of clipping
        group.remove(stripe);
        const band = new THREE.Mesh(
            new THREE.TorusGeometry(2.0, 0.18, 12, 48),
            new THREE.MeshStandardMaterial({ color: 0xf5e4c3, roughness: 0.7 })
        );
        band.rotation.y = Math.PI / 2;
        band.scale.set(2.85, 1, 1);
        band.position.y = 1.8;
        group.add(band);

        // Tail fin (vertical)
        const finMat = new THREE.MeshStandardMaterial({ color: 0xd94a2a, roughness: 0.55 });
        const vFin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.4, 0.12), finMat);
        vFin.position.set(-5.3, 2.5, 0);
        vFin.castShadow = true;
        group.add(vFin);

        // Tail horizontal stabilizer
        const hStab = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.12, 2.2), finMat);
        hStab.position.set(-5.3, 1.8, 0);
        hStab.castShadow = true;
        group.add(hStab);

        // Gondola (cabin)
        const gondola = new THREE.Mesh(
            new THREE.CapsuleGeometry(0.55, 2.6, 8, 14),
            new THREE.MeshStandardMaterial({ color: 0x7a5230, roughness: 0.8 })
        );
        gondola.rotation.z = Math.PI / 2;
        gondola.position.y = -0.15;
        gondola.castShadow = true;
        group.add(gondola);

        // Cabin windows (glowing at night)
        const windowMat = new THREE.MeshStandardMaterial({
            color: 0xfff0c8,
            emissive: 0xffb866,
            emissiveIntensity: 0.8,
            roughness: 0.3
        });
        for (let i = -1; i <= 1; i++) {
            const w = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10), windowMat);
            w.position.set(i * 0.85, -0.15, 0.55);
            group.add(w);
            const w2 = w.clone();
            w2.position.z = -0.55;
            group.add(w2);
        }

        // Suspension cables from gondola up to envelope
        const cableMat = new THREE.LineBasicMaterial({ color: 0x1a1a1a });
        const cableAnchors = [
            [-1.4, 0.25, -0.35], [-1.4, 0.25, 0.35],
            [1.4, 0.25, -0.35], [1.4, 0.25, 0.35]
        ];
        for (const [x, y, z] of cableAnchors) {
            const topX = x * 0.55;
            const pts = [
                new THREE.Vector3(x, y, z),
                new THREE.Vector3(topX, 1.4, z * 0.4)
            ];
            const geo = new THREE.BufferGeometry().setFromPoints(pts);
            group.add(new THREE.Line(geo, cableMat));
        }

        // Propeller at rear of gondola
        const hub = new THREE.Mesh(
            new THREE.CylinderGeometry(0.1, 0.1, 0.25, 10),
            new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.7, roughness: 0.3 })
        );
        hub.rotation.z = Math.PI / 2;
        hub.position.set(-1.6, -0.15, 0);
        group.add(hub);

        const propeller = new THREE.Group();
        propeller.position.set(-1.75, -0.15, 0);
        const bladeMat = new THREE.MeshStandardMaterial({
            color: 0xaaaaaa, metalness: 0.6, roughness: 0.4
        });
        for (let i = 0; i < 3; i++) {
            const blade = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.0, 0.14), bladeMat);
            blade.position.y = 0.5;
            const arm = new THREE.Group();
            arm.rotation.x = (i * Math.PI * 2) / 3;
            arm.add(blade);
            propeller.add(arm);
        }
        group.add(propeller);
        this.propeller = propeller;

        // Warm cabin light
        const cabinLight = new THREE.PointLight(0xffbb77, 1.1, 26, 1.8);
        cabinLight.position.set(0, -0.1, 0);
        group.add(cabinLight);

        // Tiny navigation running lights (red port, green starboard)
        const red = new THREE.PointLight(0xff2222, 0.6, 12, 2);
        red.position.set(0, 1.8, -2.1);
        group.add(red);
        const green = new THREE.PointLight(0x22ff44, 0.6, 12, 2);
        green.position.set(0, 1.8, 2.1);
        group.add(green);

        return group;
    }

    // ------------------------------------------------------------------
    // Input
    // ------------------------------------------------------------------
    _installInput() {
        this._keyDown = (e) => {
            // Toggle with F, regardless of active state
            if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                // Don't steal F when typing in an input/textarea
                const t = e.target;
                if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
                e.preventDefault();
                e.stopImmediatePropagation();
                this.toggle();
                return;
            }

            if (!this.active) return;
            this.keys[e.code] = true;
            if (CAPTURED_KEYS.has(e.code)) {
                // Prevent other systems (pause on space, stats on S, etc.) while flying
                e.preventDefault();
                e.stopImmediatePropagation();
            }
        };
        this._keyUp = (e) => {
            this.keys[e.code] = false;
            if (this.active && CAPTURED_KEYS.has(e.code)) {
                e.preventDefault();
                e.stopImmediatePropagation();
            }
        };
        // Capture phase so we intercept before other keydown listeners
        window.addEventListener('keydown', this._keyDown, { capture: true });
        window.addEventListener('keyup', this._keyUp, { capture: true });
    }

    // ------------------------------------------------------------------
    // HUD
    // ------------------------------------------------------------------
    _buildHUD() {
        // Persistent hint button
        const hint = document.createElement('div');
        hint.id = 'airship-hint';
        hint.style.cssText = `
            position: fixed;
            top: 14px;
            right: 14px;
            background: linear-gradient(135deg, rgba(40,60,90,0.85), rgba(20,30,50,0.95));
            border: 1px solid rgba(200, 150, 80, 0.45);
            border-radius: 20px;
            padding: 6px 14px;
            color: #ffd68a;
            font-family: 'Segoe UI', sans-serif;
            font-size: 12px;
            z-index: 1100;
            cursor: pointer;
            user-select: none;
            box-shadow: 0 4px 14px rgba(0,0,0,0.4);
            transition: transform 0.15s ease, background 0.2s ease;
        `;
        hint.innerHTML = '\uD83C\uDF88 Press <b>F</b> to board airship';
        hint.title = 'Board / exit airship (F)';
        hint.addEventListener('click', () => this.toggle());
        hint.addEventListener('mouseenter', () => hint.style.transform = 'scale(1.05)');
        hint.addEventListener('mouseleave', () => hint.style.transform = 'scale(1)');
        document.body.appendChild(hint);
        this.hint = hint;

        // Full control panel (shown when active)
        const hud = document.createElement('div');
        hud.id = 'airship-hud';
        hud.style.cssText = `
            position: fixed;
            bottom: 18px;
            left: 50%;
            transform: translateX(-50%);
            background: linear-gradient(to bottom, rgba(20,30,50,0.88), rgba(10,15,25,0.96));
            border: 1px solid rgba(200, 150, 80, 0.55);
            border-radius: 12px;
            padding: 10px 20px;
            color: #ffd68a;
            font-family: 'Segoe UI', sans-serif;
            font-size: 13px;
            z-index: 1200;
            display: none;
            text-align: center;
            box-shadow: 0 10px 40px rgba(0,0,0,0.6);
            min-width: 420px;
        `;
        hud.innerHTML = `
            <div style="color:#ffaa55;font-weight:600;letter-spacing:1.5px;margin-bottom:6px;">
              \uD83C\uDF88 AIRSHIP CONTROLS
            </div>
            <div style="line-height:1.6;">
              <b>W/S</b> Throttle &nbsp;\u2022&nbsp;
              <b>A/D</b> Turn &nbsp;\u2022&nbsp;
              <b>Space/Shift</b> Altitude &nbsp;\u2022&nbsp;
              <b>F</b> Exit
            </div>
            <div id="airship-stats" style="margin-top:6px;color:#9ecbff;font-size:11px;letter-spacing:0.5px;"></div>
        `;
        document.body.appendChild(hud);
        this.hud = hud;
        this.hudStats = hud.querySelector('#airship-stats');
    }

    // ------------------------------------------------------------------
    // Activation / deactivation
    // ------------------------------------------------------------------
    toggle() {
        if (this.active) this.deactivate();
        else this.activate();
    }

    activate() {
        if (this.active) return;
        this.active = true;
        this.mesh.visible = true;
        this.hud.style.display = 'block';
        if (this.hint) {
            this.hint.innerHTML = '\uD83C\uDF88 <b>F</b> to exit airship';
        }

        if (this.controls) {
            this.controls.enabled = false;
        }

        // Save camera state for graceful restore
        this.savedCameraUp.copy(this.camera.up);
        this.savedCameraPos.copy(this.camera.position);

        // Spawn where the user is currently looking at the planet
        const camDir = this.camera.position.clone().normalize();
        if (camDir.lengthSq() < 0.001) camDir.set(0, 1, 0);
        this.direction.copy(camDir);
        this.altitude = 24;
        this.heading = 0;
        this.speed = 0;

        // Initial mesh placement so it doesn't snap on first update
        this._applyTransform();

        console.log('[Airship] \uD83C\uDF88 Airship activated. WASD to fly, Space/Shift for altitude, F to exit.');
    }

    deactivate() {
        if (!this.active) return;
        this.active = false;
        this.mesh.visible = false;
        this.hud.style.display = 'none';
        if (this.hint) {
            this.hint.innerHTML = '\uD83C\uDF88 Press <b>F</b> to board airship';
        }

        if (this.controls) {
            this.controls.enabled = true;
            // Re-target orbit controls at planet center
            if (this.controls.target) this.controls.target.set(0, 0, 0);
        }

        // Restore camera up; leave position where it is so the exit feels connected
        this.camera.up.copy(this.savedCameraUp);
        this.camera.lookAt(0, 0, 0);

        // Clear key state so held keys don't leak
        this.keys = Object.create(null);

        console.log('[Airship] Exited airship mode.');
    }

    // ------------------------------------------------------------------
    // Per-frame update
    // ------------------------------------------------------------------
    update(delta) {
        if (!this.active) return;
        // Clamp delta to avoid huge steps after tab-switch
        const dt = Math.min(delta, 0.1);

        const throttle = (this.keys['KeyW'] ? 1 : 0) - (this.keys['KeyS'] ? 1 : 0);
        const turn = (this.keys['KeyA'] ? 1 : 0) - (this.keys['KeyD'] ? 1 : 0);
        const ascendKey = this.keys['Space'] ? 1 : 0;
        const descendKey = (this.keys['ShiftLeft'] || this.keys['ShiftRight']) ? 1 : 0;
        const ascend = ascendKey - descendKey;

        // Heading update
        this.heading += turn * this.turnSpeed * dt;

        // Speed update (eased toward target)
        const targetSpeed = throttle * this.maxSpeed;
        const da = this.acceleration * dt;
        if (this.speed < targetSpeed) this.speed = Math.min(targetSpeed, this.speed + da);
        else this.speed = Math.max(targetSpeed, this.speed - da);
        // Natural drag when no throttle
        if (throttle === 0) this.speed *= Math.pow(0.35, dt);

        // Altitude
        this.altitude += ascend * this.ascendSpeed * dt;
        this.altitude = Math.max(this.altitudeMin, Math.min(this.altitudeMax, this.altitude));

        // Move along great circle if we have speed
        if (Math.abs(this.speed) > 1e-5) {
            const up = this.direction.clone().normalize();
            const forward = this._headingToTangent(up, this.heading);
            // Great-circle axis perpendicular to both
            const axis = new THREE.Vector3().crossVectors(up, forward).normalize();
            const angular = this.speed * dt;
            const quat = new THREE.Quaternion().setFromAxisAngle(axis, angular);
            this.direction.applyQuaternion(quat).normalize();
        }

        this.bobPhase += dt * 1.2;
        this.propellerSpin += dt * (2 + Math.abs(this.speed) * 30);

        this._applyTransform();
        this._updateCamera(dt);
        this._updateHUD();
    }

    _headingToTangent(up, heading) {
        // Build a stable tangent basis at `up`, then rotate by heading.
        let ref = new THREE.Vector3(0, 1, 0);
        if (Math.abs(up.dot(ref)) > 0.95) ref.set(1, 0, 0);
        const east = new THREE.Vector3().crossVectors(ref, up).normalize();
        const north = new THREE.Vector3().crossVectors(up, east).normalize();
        return east.multiplyScalar(Math.sin(heading))
            .add(north.multiplyScalar(Math.cos(heading)));
    }

    _applyTransform() {
        const up = this.direction.clone().normalize();
        const forward = this._headingToTangent(up, this.heading);
        const right = new THREE.Vector3().crossVectors(forward, up).normalize();

        // Gentle bob and bank
        const bob = Math.sin(this.bobPhase) * 0.3;
        const radius = PLANET_RADIUS + this.altitude + bob;
        const worldPos = up.clone().multiplyScalar(radius);
        this.mesh.position.copy(worldPos);

        // Three.js convention: model +X right, +Y up, +Z forward-out-of-screen
        // We want mesh forward (+X of envelope due to scaling) to match flight forward.
        // Our envelope is elongated on local X, so the ship's forward is local +X.
        // Basis: (forward, up, right) → rotation matrix columns
        const m = new THREE.Matrix4();
        m.makeBasis(forward, up, right);
        const baseQuat = new THREE.Quaternion().setFromRotationMatrix(m);

        // Slight bank when turning
        const bankAmount = THREE.MathUtils.clamp(
            ((this.keys['KeyA'] ? 1 : 0) - (this.keys['KeyD'] ? 1 : 0)) * 0.25,
            -0.35, 0.35
        );
        const bank = new THREE.Quaternion().setFromAxisAngle(
            new THREE.Vector3(1, 0, 0), bankAmount
        );
        baseQuat.multiply(bank);
        this.mesh.quaternion.copy(baseQuat);

        if (this.propeller) this.propeller.rotation.x = this.propellerSpin;
    }

    _updateCamera(dt) {
        const up = this.direction.clone().normalize();
        const forward = this._headingToTangent(up, this.heading);

        const backDist = 16;
        const upDist = 6;
        const targetCamPos = this.mesh.position.clone()
            .add(up.clone().multiplyScalar(upDist))
            .sub(forward.clone().multiplyScalar(backDist));

        // Lerp camera smoothly
        const alpha = 1 - Math.pow(0.001, dt); // framerate-independent smoothing
        this.camera.position.lerp(targetCamPos, Math.min(1, alpha * 4));
        this.camera.up.lerp(up, Math.min(1, alpha * 3));
        this.camera.lookAt(this.mesh.position);
    }

    _updateHUD() {
        if (!this.hudStats) return;
        const knots = Math.abs(this.speed * 180).toFixed(0);
        let hdg = ((this.heading * 180 / Math.PI) % 360 + 360) % 360;
        const altitudeTxt = this.altitude.toFixed(1);
        const compass = this._compassLabel(hdg);
        this.hudStats.textContent =
            `ALT ${altitudeTxt} m  \u2022  SPD ${knots} kn  \u2022  HDG ${hdg.toFixed(0)}\u00B0 ${compass}`;
    }

    _compassLabel(deg) {
        const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
        return dirs[Math.round(deg / 45) % 8];
    }

    dispose() {
        window.removeEventListener('keydown', this._keyDown, { capture: true });
        window.removeEventListener('keyup', this._keyUp, { capture: true });
        if (this.mesh && this.mesh.parent) this.mesh.parent.remove(this.mesh);
        if (this.hud) this.hud.remove();
        if (this.hint) this.hint.remove();
    }
}
