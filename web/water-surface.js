// Opt-in water effects shared by House Vibes and Riffpad. No executable GLB data.
// Ordinary glTF physical material + maps remain usable without this extension.
export function installWaterSurface(THREE, material, clock) {
  const spec = material.userData?.riffpadSurface;
  if (spec?.version !== 1 || !['water', 'water-bed'].includes(spec.type)) return false;
  const water = spec.type === 'water';
  if (!water && material.map) { material.map.colorSpace=THREE.NoColorSpace; material.map.needsUpdate=true; }
  const reflection = water ? { surfaceReflection: { value: null }, surfaceReflectionMatrix: { value: new THREE.Matrix4() }, surfaceReflectionReady: { value: 0 } } : null;
  if (water) material._surfaceReflection = reflection;
  const oldCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    oldCompile.call(material, shader, renderer);
    shader.uniforms.surfaceTime = clock;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSurfaceWorld; varying vec3 vSurfaceNormal;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSurfaceWorld=(modelMatrix*vec4(transformed,1.0)).xyz; vSurfaceNormal=normalize(mat3(modelMatrix)*objectNormal);');
    shader.fragmentShader = 'uniform float surfaceTime; varying vec3 vSurfaceWorld; varying vec3 vSurfaceNormal;\n' + shader.fragmentShader;
    if (water) {
      Object.assign(shader.uniforms, reflection);
      shader.fragmentShader = 'uniform sampler2D surfaceReflection; uniform mat4 surfaceReflectionMatrix; uniform float surfaceReflectionReady;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
        vec2 p = vSurfaceWorld.xz;
        float t = surfaceTime;
        vec2 slope = vec2(.93,.37)*.045*cos(dot(p,vec2(.93,.37))*8.1-t*1.08)
          + vec2(-.46,.89)*.030*cos(dot(p,vec2(-.46,.89))*13.7+t*.83)
          + vec2(.62,-.78)*.016*cos(dot(p,vec2(.62,-.78))*27.3-t*1.47)
          + vec2(.21,.98)*.008*cos(dot(p,vec2(.21,.98))*43.1+t*1.93);
        normal = normalize(mat3(viewMatrix)*vec3(-slope.x,1.0,-slope.y));
        #ifdef DOUBLE_SIDED
          normal *= faceDirection;
        #endif
      `);
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec4 reflectedUV = surfaceReflectionMatrix*vec4(vSurfaceWorld,1.0);
        vec2 projected = reflectedUV.xy/reflectedUV.w;
        vec3 worldRipple = inverseTransformDirection(normal,viewMatrix);
        projected += worldRipple.xz*.065;
        float inReflection = step(0.0,projected.x)*step(projected.x,1.0)*step(0.0,projected.y)*step(projected.y,1.0)*step(0.0,reflectedUV.w)*surfaceReflectionReady;
        float fresnel = .02037 + .97963*pow(1.0-clamp(dot(normal,normalize(vViewPosition)),0.0,1.0),5.0);
        vec3 reflectedColour = texture2D(surfaceReflection,clamp(projected,vec2(.002),vec2(.998))).rgb;
        reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular,reflectedColour*fresnel,inReflection);
      `);
    } else {
      // The map contains irradiance structure, not painted shadows or gelcoat colour.
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec3 n = abs(vSurfaceNormal);
          vec2 p = n.y>max(n.x,n.z)?vSurfaceWorld.xz:n.x>n.z?vSurfaceWorld.zy:vSurfaceWorld.xy;
          vec2 drift = vec2(surfaceTime*.013,surfaceTime*.009);
          vec2 warp = .035*vec2(sin(p.y*3.3+surfaceTime*.5),cos(p.x*3.7-surfaceTime*.4));
          float ca = texture2D(map,p/1.5+drift+warp).r;
          float cb = texture2D(map,p/1.47-drift*.7-warp).r;
          float lightPattern = mix(ca,cb,.22);
          diffuseColor.rgb *= .65 + 3.2*pow(lightPattern,2.0);
        #endif
      `);
    }
  };
  material.customProgramCacheKey = () => 'riffpad-water-surface-v1-' + spec.type;
  material.needsUpdate = true;
  return true;
}

// One small, throttled scene reflection per visible water plane. Uses the real
// surroundings rather than the studio/environment image. No extra geometry.
export function createWaterReflection(THREE, renderer, scene, camera, mesh) {
  const uniforms = mesh.material._surfaceReflection;
  if (!uniforms) return null;
  const target = new THREE.WebGLRenderTarget(512,512,{type:THREE.HalfFloatType,depthBuffer:true});
  const mirror = new THREE.PerspectiveCamera(), position=new THREE.Vector3(), direction=new THREE.Vector3(), up=new THREE.Vector3();
  const plane = new THREE.Plane(new THREE.Vector3(0,1,0),0);
  const bias = new THREE.Matrix4().set(.5,0,0,.5,0,.5,0,.5,0,0,.5,.5,0,0,0,1);
  const frustum=new THREE.Frustum(), projection=new THREE.Matrix4();
  let last=-Infinity;
  uniforms.surfaceReflection.value=target.texture;
  return {
    update(seconds) {
      if(seconds-last<.2 || scene.overrideMaterial) return;
      for(let node=mesh;node;node=node.parent)if(!node.visible)return;
      camera.updateMatrixWorld();mesh.updateWorldMatrix(true,false);
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
      if(!frustum.intersectsObject(mesh))return;
      if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox();
      const level = mesh.localToWorld(mesh.geometry.boundingBox.getCenter(new THREE.Vector3())).y;
      camera.getWorldPosition(position); if(position.y<=level+.001)return;
      last=seconds; camera.getWorldDirection(direction);
      mirror.position.copy(position); mirror.position.y=2*level-position.y;
      direction.y=-direction.y; up.copy(camera.up).transformDirection(camera.parent?.matrixWorld || new THREE.Matrix4());up.y=-up.y;
      mirror.up.copy(up);mirror.lookAt(mirror.position.clone().add(direction));
      mirror.near=camera.near;mirror.far=camera.far;mirror.projectionMatrix.copy(camera.projectionMatrix);mirror.projectionMatrixInverse.copy(camera.projectionMatrixInverse);mirror.updateMatrixWorld();
      uniforms.surfaceReflectionMatrix.value.copy(bias).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
      plane.constant=-level-.015;
      const oldTarget=renderer.getRenderTarget(),oldClip=renderer.clippingPlanes,oldLocal=renderer.localClippingEnabled,oldXR=renderer.xr.enabled,oldAuto=renderer.shadowMap.autoUpdate,visible=mesh.visible;
      try {
        mesh.visible=false;renderer.xr.enabled=false;renderer.shadowMap.autoUpdate=false;
        renderer.clippingPlanes=[...oldClip,plane];renderer.localClippingEnabled=true;
        renderer.setRenderTarget(target);renderer.clear();renderer.render(scene,mirror);
        uniforms.surfaceReflectionReady.value=1;
      } finally {
        mesh.visible=visible;renderer.setRenderTarget(oldTarget);renderer.clippingPlanes=oldClip;renderer.localClippingEnabled=oldLocal;renderer.xr.enabled=oldXR;renderer.shadowMap.autoUpdate=oldAuto;
      }
    },
    dispose(){target.dispose();uniforms.surfaceReflectionReady.value=0;}
  };
}
