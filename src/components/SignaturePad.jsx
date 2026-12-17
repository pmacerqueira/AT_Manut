import { useRef, useEffect, useCallback, useState } from 'react'
import './SignaturePad.css'

/**
 * SignaturePad — Captura de assinatura digital com canvas.
 *
 * O utilizador pode levantar o dedo/caneta quantas vezes quiser
 * (para acentos, pontos, espaços entre nome e apelido).
 * Só fica bloqueado ao tocar explicitamente em "Confirmar".
 */
export default function SignaturePad({ onChange, disabled, initialImage }) {
  const canvasRef = useRef(null)
  const drawingRef = useRef(false)
  const hasInkRef = useRef(false)
  const clearedRef = useRef(false)
  const paintGenRef = useRef(0)
  const notifiedInitialRef = useRef('')
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const [isDrawing, setIsDrawing] = useState(false)
  const [locked, setLocked] = useState(false)
  const [hasSigned, setHasSigned] = useState(false)
  const [strokeCount, setStrokeCount] = useState(0)

  const getPoint = useCallback((e) => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const scaleX = (canvas.width / dpr) / rect.width
    const scaleY = (canvas.height / dpr) / rect.height
    const clientX = e.touches ? e.touches[0].clientX : e.clientX
    const clientY = e.touches ? e.touches[0].clientY : e.clientY
    return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY }
  }, [])

  const canvasTemTinta = useCallback((canvas) => {
    if (!canvas) return false
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return false
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    for (let i = 3; i < data.length; i += 16) {
      if (data[i] !== 0) return true
    }
    return false
  }, [])

  const startDraw = useCallback((e) => {
    e.preventDefault()
    if (disabled || locked) return
    const pt = getPoint(e)
    if (!pt) return
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx) return
    ctx.beginPath()
    ctx.moveTo(pt.x, pt.y)
    drawingRef.current = true
    setIsDrawing(true)
  }, [disabled, locked, getPoint])

  const draw = useCallback((e) => {
    e.preventDefault()
    if (!drawingRef.current || disabled || locked) return
    const pt = getPoint(e)
    if (!pt) return
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx) return
    ctx.lineTo(pt.x, pt.y)
    ctx.stroke()
  }, [isDrawing, disabled, locked, getPoint])

  const endDraw = useCallback((e) => {
    e.preventDefault()
    if (!drawingRef.current) return
    drawingRef.current = false
    setIsDrawing(false)
    const canvas = canvasRef.current
    if (!canvas || !canvasTemTinta(canvas)) return
    hasInkRef.current = true
    clearedRef.current = false
    paintGenRef.current += 1
    setHasSigned(true)
    setStrokeCount(prev => prev + 1)
    onChange?.(canvas.toDataURL('image/png'))
  }, [canvasTemTinta, onChange])

  const confirmSignature = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !canvasTemTinta(canvas)) {
      onChange?.(null)
      return
    }
    hasInkRef.current = true
    clearedRef.current = false
    setLocked(true)
    onChange?.(canvas.toDataURL('image/png'))
  }, [canvasTemTinta, onChange])

  const unlock = useCallback(() => {
    setLocked(false)
  }, [])

  const clear = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    hasInkRef.current = false
    clearedRef.current = true
    paintGenRef.current += 1
    drawingRef.current = false
    setLocked(false)
    setHasSigned(false)
    setStrokeCount(0)
    onChange?.(null)
  }, [onChange])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let alive = true
    const paint = (ctx, src, w, h) => {
      const geracao = paintGenRef.current
      const img = new Image()
      img.onload = () => {
        if (!alive || geracao !== paintGenRef.current || drawingRef.current) return
        const eInicial = src === initialImage
        if (eInicial && (clearedRef.current || hasInkRef.current)) return
        if (!eInicial && clearedRef.current) return
        ctx.drawImage(img, 0, 0, w, h)
        if (eInicial && !hasInkRef.current && !clearedRef.current) {
          setHasSigned(true)
          setLocked(true)
          if (initialImage && notifiedInitialRef.current !== initialImage) {
            notifiedInitialRef.current = initialImage
            onChangeRef.current?.(initialImage)
          }
        }
      }
      img.src = src
    }
    const setupCanvas = () => {
      if (!alive || drawingRef.current) return
      const dpr = window.devicePixelRatio || 1
      const rect = canvas.getBoundingClientRect()
      const w = Math.max(1, Math.round(rect.width || 400))
      const h = Math.max(1, Math.round(rect.height || 150))
      const nextW = Math.round(w * dpr)
      const nextH = Math.round(h * dpr)
      if (canvas.width === nextW && canvas.height === nextH && canvas.dataset.ready === '1') return
      let copia = null
      if (hasInkRef.current && canvas.width > 0 && canvas.height > 0) {
        copia = document.createElement('canvas')
        copia.width = canvas.width
        copia.height = canvas.height
        copia.getContext('2d')?.drawImage(canvas, 0, 0)
      }
      canvas.width = nextW
      canvas.height = nextH
      canvas.dataset.ready = '1'
      const ctx = canvas.getContext('2d')
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.strokeStyle = '#1a1a1a'
      ctx.lineWidth = 2
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      if (copia && !clearedRef.current) {
        ctx.drawImage(copia, 0, 0, w, h)
      } else if (!hasInkRef.current && !clearedRef.current && initialImage) {
        paint(ctx, initialImage, w, h)
      }
    }
    setupCanvas()
    const ro = new ResizeObserver(setupCanvas)
    ro.observe(canvas)
    return () => {
      alive = false
      ro.disconnect()
    }
  }, [initialImage])

  return (
    <div className="signature-pad">
      <div className="signature-canvas-wrap">
        <canvas
          ref={canvasRef}
          className={`signature-canvas${locked ? ' signature-canvas-locked' : ''}`}
          onMouseDown={startDraw}
          onMouseMove={draw}
          onMouseUp={endDraw}
          onMouseLeave={endDraw}
          onTouchStart={startDraw}
          onTouchMove={draw}
          onTouchEnd={endDraw}
          style={{ opacity: disabled ? 0.6 : 1, pointerEvents: (disabled || locked) ? 'none' : 'auto' }}
        />
        {locked && !disabled && (
          <button type="button" className="signature-unlock" onClick={unlock} aria-label="Editar assinatura">
            Tocar para editar
          </button>
        )}
        {!locked && !disabled && hasSigned && !isDrawing && (
          <div className="signature-hint">
            Pode continuar a escrever — toque em Confirmar quando terminar
          </div>
        )}
      </div>
      {!disabled && (
        <div className="signature-actions">
          <button type="button" className="signature-clear" onClick={clear}>
            Limpar
          </button>
          {hasSigned && !locked && (
            <button
              type="button"
              className={`signature-lock-btn${strokeCount > 0 && !isDrawing ? ' signature-lock-pulse' : ''}`}
              onClick={confirmSignature}
            >
              ✓ Confirmar assinatura
            </button>
          )}
        </div>
      )}
    </div>
  )
}
