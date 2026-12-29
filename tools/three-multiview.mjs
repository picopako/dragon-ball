// 给 three 的 WebGLRenderer 加上两项底层能力：
//  1. 一次绘制同时画两只眼（OVR_multiview2 / OCULUS_multiview），three 0.188 只在另一套渲染器里支持；
//  2. 单网格多区间一次提交（WEBGL_multi_draw），并同步在 renderer.info.render.segments 中记录实际提交段数。
// 只在构建时改写源码，不动 node_modules。每处替换都必须恰好匹配一次，three 升级后对不上会直接构建失败。

/** 注入 three 模块末尾的辅助代码。 */
const HELPERS = /* js */ `
/** 设备能不能一次画两只眼。连抗锯齿一起试画一次；要抗锯齿却不支持时返回 null，宁可照旧画两遍也不降画质。 */
function probeMultiview( gl, antialias ) {
	const ovr = gl.getExtension( 'OVR_multiview2' ), oculus = gl.getExtension( 'OCULUS_multiview' );
	const ext = antialias ? [ oculus, ovr ].find( ( e ) => e && typeof e.framebufferTextureMultisampleMultiviewOVR === 'function' ) : ( ovr || oculus );
	if ( ! ext || typeof gl.createFramebuffer !== 'function' ) return null;
	const samples = antialias ? Math.min( 4, gl.getParameter( gl.MAX_SAMPLES ) ) : 0;
	const attach = ( slot, texture ) => samples
		? ext.framebufferTextureMultisampleMultiviewOVR( gl.FRAMEBUFFER, slot, texture, 0, samples, 0, 2 )
		: ext.framebufferTextureMultiviewOVR( gl.FRAMEBUFFER, slot, texture, 0, 0, 2 );
	const storage = ( format, width, height ) => {
		const texture = gl.createTexture();
		gl.bindTexture( gl.TEXTURE_2D_ARRAY, texture );
		gl.texStorage3D( gl.TEXTURE_2D_ARRAY, 1, format, width, height, 2 );
		return texture;
	};
	const complete = ( color, depth ) => {
		const framebuffer = gl.createFramebuffer();
		gl.bindFramebuffer( gl.FRAMEBUFFER, framebuffer );
		attach( gl.COLOR_ATTACHMENT0, color );
		attach( gl.DEPTH_ATTACHMENT, depth );
		const ok = gl.checkFramebufferStatus( gl.FRAMEBUFFER ) === gl.FRAMEBUFFER_COMPLETE;
		if ( ! ok ) {
			gl.bindFramebuffer( gl.FRAMEBUFFER, null );
			gl.deleteFramebuffer( framebuffer );
			return { framebuffer: null, ok: false };
		}
		return { framebuffer, ok: true };
	};
	while ( gl.getError() !== gl.NO_ERROR );
	const color = storage( gl.RGBA8, 16, 16 ), depth = storage( gl.DEPTH_COMPONENT24, 16, 16 );
	const { framebuffer, ok } = complete( color, depth );
	const good = ok && gl.getError() === gl.NO_ERROR;
	gl.bindFramebuffer( gl.FRAMEBUFFER, null );
	gl.bindTexture( gl.TEXTURE_2D_ARRAY, null );
	if ( framebuffer ) gl.deleteFramebuffer( framebuffer );
	gl.deleteTexture( color );
	gl.deleteTexture( depth );
	if ( ! good ) return null;
	// 系统每帧可能轮换几张颜色纹理，各配一个帧缓冲；深度没有随图层给出时自己建一张共用
	let known = new Map(), own = null;
	return {
		samples,
		framebuffer( image, width, height, created ) {
			let entry = known.get( image.colorTexture );
			if ( ! entry ) {
				const depthTexture = image.depthStencilTexture || ( own = own || storage( gl.DEPTH_COMPONENT24, width, height ) );
				entry = complete( image.colorTexture, depthTexture );
				if ( ! entry.ok ) {
					console.warn( '一次画双眼的帧缓冲不完整，自动退回双遍绘制' );
					return null;
				}
				known.set( image.colorTexture, entry );
				created();
			}
			return entry.framebuffer;
		},
		dispose() {
			for ( const { framebuffer } of known.values() ) if ( framebuffer ) gl.deleteFramebuffer( framebuffer );
			if ( own ) gl.deleteTexture( own );
			known = new Map();
			own = null;
		}
	};
}

const _bothEyes = {
	projection: [ new Matrix4(), new Matrix4() ], view: [ new Matrix4(), new Matrix4() ], modelView: [ new Matrix4(), new Matrix4() ],
	position: [ new Vector3(), new Vector3() ], turn: new Matrix4(), back: new Matrix4()
};

/** 由两眼相机算出共用朝向的矩阵。projection' × view' 与原来的 projection × view 相等。 */
function updateBothEyes( cameras ) {
	const { projection, view, position, turn, back } = _bothEyes;
	for ( let i = 0; i < 2; i ++ ) {
		position[ i ].setFromMatrixPosition( cameras[ i ].matrixWorld );
		view[ i ].extractRotation( cameras[ 0 ].matrixWorld ).setPosition( position[ i ] ).invert();
		turn.extractRotation( cameras[ i ].matrixWorldInverse );
		projection[ i ].multiplyMatrices( cameras[ i ].projectionMatrix, turn ).multiply( back.extractRotation( cameras[ 0 ].matrixWorld ) );
	}
	return _bothEyes;
}

const _eyeUniforms = [
	'uniform mat4 projectionMatrices[ 2 ];', 'uniform mat4 viewMatrices[ 2 ];', 'uniform vec3 cameraPositions[ 2 ];',
	'#define projectionMatrix projectionMatrices[ gl_ViewID_OVR ]', '#define viewMatrix viewMatrices[ gl_ViewID_OVR ]', '#define cameraPosition cameraPositions[ gl_ViewID_OVR ]',
].join( '\\n' );
const _eyeExtension = '#extension GL_OVR_multiview2 : require\\n';

/** three 有两个函数的形参也叫 viewMatrix，会被上面的宏替换坏，先改名。 */
function freeNames( shader ) {
	return shader.replace( /in mat4 viewMatrix \\) \\{[^}]*\\}/g, ( body ) => body.replace( /\\bviewMatrix\\b/g, 'eyeMatrix' ) );
}

function multiviewVertex( prefix ) {
	return prefix.replace( 'uniform mat4 modelViewMatrix;', 'uniform mat4 modelViewMatrices[ 2 ];\\n#define modelViewMatrix modelViewMatrices[ gl_ViewID_OVR ]' )
		.replace( 'uniform mat4 projectionMatrix;', '' ).replace( 'uniform mat4 viewMatrix;', '' ).replace( 'uniform vec3 cameraPosition;', _eyeUniforms );
}

function multiviewFragment( prefix ) {
	return prefix.replace( 'uniform mat4 viewMatrix;', '' ).replace( 'uniform vec3 cameraPosition;', _eyeUniforms );
}
`;

/** [说明, 原文, 改成]。原文里的连续空白按一个匹配。 */
const PATCHES = [
  ['段数统计字段', `const render = {
		frame: 0,
		calls: 0,
		triangles: 0,`, `const render = {
		frame: 0,
		calls: 0,
		segments: 0,
		triangles: 0,`],
  ['段数统计累加', 'render.calls ++;', 'render.calls ++; render.segments ++;'],
  ['段数统计清零', `render.calls = 0;
		render.triangles = 0;`, `render.calls = 0;
		render.segments = 0;
		render.triangles = 0;`],
  ['着色器前缀', `const vertexGlsl = versionString + prefixVertex + vertexShader;
	const fragmentGlsl = versionString + prefixFragment + fragmentShader;`, `const _both = parameters.multiview === true;
	const vertexGlsl = _both ? versionString + _eyeExtension + 'layout( num_views = 2 ) in;\\n' + multiviewVertex( prefixVertex ) + freeNames( vertexShader ) : versionString + prefixVertex + vertexShader;
	const fragmentGlsl = _both ? versionString + _eyeExtension + multiviewFragment( prefixFragment ) + freeNames( fragmentShader ) : versionString + prefixFragment + fragmentShader;`],
  ['程序参数', 'customProgramCacheKey: material.customProgramCacheKey()', `multiview: currentRenderTarget !== null && currentRenderTarget.multiview === true && material.isRawShaderMaterial !== true,
			customProgramCacheKey: material.customProgramCacheKey()`],
  ['程序缓存键', 'array.push( parameters.customProgramCacheKey );', `array.push( parameters.multiview );
		array.push( parameters.customProgramCacheKey );`],
  ['变体键', "const programVariantKey = materialProperties.currentProgram.id + ',' + colorSpace + ',' + toneMapping;",
    "const _both = _currentRenderTarget !== null && _currentRenderTarget.multiview === true;\n\t\t\tconst programVariantKey = materialProperties.currentProgram.id + ',' + colorSpace + ',' + toneMapping + ',' + _both;"],
  ['变体命中', `materialProperties.outputColorSpace = colorSpace;
				materialProperties.toneMapping = toneMapping;`, `materialProperties.outputColorSpace = colorSpace;
				materialProperties.toneMapping = toneMapping;
				materialProperties.multiview = _both;`],
  ['材质记录', 'materialProperties.toneMapping = parameters.toneMapping;', `materialProperties.toneMapping = parameters.toneMapping;
			materialProperties.multiview = parameters.multiview;`],
  ['切换判断', 'materialProperties.outputColorSpace !== colorSpace || materialProperties.toneMapping !== toneMapping',
    `materialProperties.outputColorSpace !== colorSpace || materialProperties.toneMapping !== toneMapping ||
					materialProperties.multiview !== ( _currentRenderTarget !== null && _currentRenderTarget.multiview === true )`],
  ['相机矩阵', "p_uniforms.setValue( _gl, 'viewMatrix', camera.matrixWorldInverse );", `p_uniforms.setValue( _gl, 'viewMatrix', camera.matrixWorldInverse );

				if ( _eyes !== null ) {

					p_uniforms.setValue( _gl, 'projectionMatrices', _eyes.projection );
					p_uniforms.setValue( _gl, 'viewMatrices', _eyes.view );
					p_uniforms.setValue( _gl, 'cameraPositions', _eyes.position );

				}`],
  ['物体矩阵', "p_uniforms.setValue( _gl, 'modelViewMatrix', object.modelViewMatrix );", `if ( _eyes !== null ) {

				_eyes.modelView[ 0 ].multiplyMatrices( _eyes.view[ 0 ], object.matrixWorld );
				_eyes.modelView[ 1 ].multiplyMatrices( _eyes.view[ 1 ], object.matrixWorld );
				p_uniforms.setValue( _gl, 'modelViewMatrices', _eyes.modelView );

			} else p_uniforms.setValue( _gl, 'modelViewMatrix', object.modelViewMatrix );`],
  ['多段合批', `else if ( geometry.isInstancedBufferGeometry ) {

				const maxInstanceCount = geometry._maxInstanceCount !== undefined ? geometry._maxInstanceCount : Infinity;
				const instanceCount = Math.min( geometry.instanceCount, maxInstanceCount );

				renderer.renderInstances( drawStart, drawCount, instanceCount );

			} else {

				renderer.render( drawStart, drawCount );

			}`, `else if ( geometry.isInstancedBufferGeometry ) {

				const maxInstanceCount = geometry._maxInstanceCount !== undefined ? geometry._maxInstanceCount : Infinity;
				const instanceCount = Math.min( geometry.instanceCount, maxInstanceCount );

				renderer.renderInstances( drawStart, drawCount, instanceCount );

			} else if ( object._multiDrawCount !== undefined ) {

				if ( object._multiDrawCount > 0 ) {
					if ( extensions.get( 'WEBGL_multi_draw' ) ) {
						renderer.renderMultiDraw( object._multiDrawStarts, object._multiDrawCounts, object._multiDrawCount );
						info.render.segments += object._multiDrawCount - 1;
					} else {
						const _bpe = index ? attributes.get( index ).bytesPerElement : 1;
						for ( let _i = 0; _i < object._multiDrawCount; _i ++ ) renderer.render( object._multiDrawStarts[ _i ] / _bpe, object._multiDrawCounts[ _i ] );
					}
				}

			} else {

				renderer.render( drawStart, drawCount );

			}`],
  ['渲染器状态', 'function renderScene( currentRenderList, scene, camera, viewport ) {', `let _eyes = null;

		function renderScene( currentRenderList, scene, camera, viewport ) {`],
  ['场景绘制', `for ( let i = 0, l = cameras.length; i < l; i ++ ) {

						const camera2 = cameras[ i ];

						renderScene( currentRenderList, scene, camera2, camera2.viewport );

					}`, `if ( _currentRenderTarget !== null && _currentRenderTarget.multiview === true ) {

						_eyes = updateBothEyes( cameras );
						renderScene( currentRenderList, scene, cameras[ 0 ], cameras[ 0 ].viewport );
						_eyes = null;
						// 深度不交给系统合成时直接丢弃，片上渲染省一次写回
						if ( _currentRenderTarget.resolveDepthBuffer === false ) _gl.invalidateFramebuffer( _gl.FRAMEBUFFER, [ _gl.DEPTH_ATTACHMENT ] );

					} else for ( let i = 0, l = cameras.length; i < l; i ++ ) {

						const camera2 = cameras[ i ];

						renderScene( currentRenderList, scene, camera2, camera2.viewport );

					}`],
  ['会话开关', "const supportsGlBinding = typeof XRWebGLBinding !== 'undefined';", `const supportsGlBinding = typeof XRWebGLBinding !== 'undefined';
		/** 是否请求一次画双眼；bothEyes 为本次会话实际启用的情况，null 表示仍画两遍。 */
		this.multiview = false;
		this.bothEyes = null;
		let fallbackToTwoPass = null;`],
  ['会话结束', 'renderer.setRenderTarget( initialRenderTarget );\n\n\t\t\tglBaseLayer = null;', `renderer.setRenderTarget( initialRenderTarget );
			if ( scope.bothEyes !== null ) scope.bothEyes.dispose();
			scope.bothEyes = null;
			fallbackToTwoPass = null;

			glBaseLayer = null;`],
  ['建立图层', 'glProjLayer = glBinding.createProjectionLayer( projectionlayerInit );', `const makeTwoPassTarget = () => Object.assign( new WebGLRenderTarget(
						glProjLayer.textureWidth,
						glProjLayer.textureHeight,
						{
							format: RGBAFormat,
							type: UnsignedByteType,
							depthTexture: new DepthTexture( glProjLayer.textureWidth, glProjLayer.textureHeight, depthType, undefined, undefined, undefined, undefined, undefined, undefined, depthFormat ),
							stencilBuffer: attributes.stencil,
							colorSpace: renderer.outputColorSpace,
							samples: attributes.antialias ? 4 : 0,
							resolveDepthBuffer: ( glProjLayer.ignoreDepthValues === false ),
							resolveStencilBuffer: ( glProjLayer.ignoreDepthValues === false ),
							storeMultisampledDepthBuffer: ( glProjLayer.ignoreDepthValues === false ),
							storeMultisampledStencilBuffer: ( glProjLayer.ignoreDepthValues === false )
						} ), { isXRRenderTarget: true } );

					scope.bothEyes = scope.multiview === true ? probeMultiview( gl, attributes.antialias ) : null;

					if ( scope.bothEyes !== null ) {

						try {

							glProjLayer = glBinding.createProjectionLayer( { ...projectionlayerInit, textureType: 'texture-array' } );
							fallbackToTwoPass = () => {
								if ( scope.bothEyes !== null ) scope.bothEyes.dispose();
								scope.bothEyes = null;
								glProjLayer = glBinding.createProjectionLayer( projectionlayerInit );
								session.updateRenderState( { layers: [ glProjLayer ] } );
								scope.setFoveation( foveation );
								const wasPresenting = scope.isPresenting;
								scope.isPresenting = false;
								renderer.setPixelRatio( 1 );
								renderer.setSize( glProjLayer.textureWidth, glProjLayer.textureHeight, false );
								scope.isPresenting = wasPresenting;
								if ( newRenderTarget !== null ) newRenderTarget.dispose();
								newRenderTarget = makeTwoPassTarget();
								renderer.state.reset();
							};

						} catch ( error ) {

							console.info( '不支持数组图层，双眼各画一遍', error );
							scope.bothEyes.dispose();
							scope.bothEyes = null;
							fallbackToTwoPass = null;

						}

					}

					if ( scope.bothEyes === null ) glProjLayer = glBinding.createProjectionLayer( projectionlayerInit );
					renderer.state.reset();`],
  ['渲染目标', 'newRenderTarget.isXRRenderTarget = true;', `if ( scope.bothEyes !== null ) {

					newRenderTarget.dispose();
					newRenderTarget = new WebGLRenderTarget( glProjLayer.textureWidth, glProjLayer.textureHeight, {
						format: RGBAFormat,
						type: UnsignedByteType,
						colorSpace: renderer.outputColorSpace,
						resolveDepthBuffer: ( glProjLayer.ignoreDepthValues === false )
					} );
					newRenderTarget.multiview = true;

				}

				newRenderTarget.isXRRenderTarget = true;`],
  ['每帧纹理', `const glSubImage = glBinding.getViewSubImage( glProjLayer, view );
						viewport = glSubImage.viewport;

						// For side-by-side projection, we only produce a single texture for both eyes.
						if ( i === 0 ) {

							renderer.setRenderTargetTextures(
								newRenderTarget,
								glSubImage.colorTexture,
								glSubImage.depthStencilTexture );

							renderer.setRenderTarget( newRenderTarget );

						}`, `let glSubImage = glBinding.getViewSubImage( glProjLayer, view );
						viewport = glSubImage.viewport;

						// For side-by-side projection, we only produce a single texture for both eyes.
						if ( i === 0 ) {

							if ( scope.bothEyes !== null ) {

								const _fb = scope.bothEyes.framebuffer( glSubImage, glProjLayer.textureWidth, glProjLayer.textureHeight, () => renderer.state.reset() );
								if ( _fb !== null ) {

									renderer.setRenderTargetFramebuffer( newRenderTarget, _fb );
									renderer.setRenderTarget( newRenderTarget );

								} else if ( fallbackToTwoPass !== null ) {

									fallbackToTwoPass();
									try {

										glSubImage = glBinding.getViewSubImage( glProjLayer, view );
										viewport = glSubImage.viewport;
										renderer.setRenderTargetTextures(
											newRenderTarget,
											glSubImage.colorTexture,
											glSubImage.depthStencilTexture );
										renderer.setRenderTarget( newRenderTarget );

									} catch ( _e ) {

										return;

									}

								}

							} else {

								renderer.setRenderTargetTextures(
									newRenderTarget,
									glSubImage.colorTexture,
									glSubImage.depthStencilTexture );

								renderer.setRenderTarget( newRenderTarget );

							}

						}`],
];

const loose = (text) => new RegExp(text.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g');

export function patchThree(source) {
  for (const [name, from, to] of PATCHES) {
    const pattern = loose(from), hits = source.match(pattern)?.length ?? 0;
    if (hits !== 1) throw new Error(`three 的「${name}」匹配到 ${hits} 处（应为 1）：three 升级后请核对 tools/three-multiview.mjs`);
    source = source.replace(pattern, () => to);
  }
  return source + HELPERS;
}

/** Vite 插件。开发模式下 three 不能预打包，否则改写不会生效。 */
export function threeMultiview() {
  return {
    name: 'three-multiview',
    enforce: 'pre',
    config: () => ({ optimizeDeps: { exclude: ['three'] } }),
    transform(code, id) {
      return /three\/build\/three\.module\.js(\?|$)/.test(id) ? { code: patchThree(code), map: null } : null;
    },
  };
}
