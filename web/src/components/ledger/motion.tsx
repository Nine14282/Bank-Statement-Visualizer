import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { cn } from '@/lib/utils'

// Fades and lifts its content in the first time it scrolls into view (`now`: on mount, for above-the-fold cards).
export function Reveal({ delay = 0, now = false, className, style, ...rest }: ComponentProps<'div'> & { delay?: number; now?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(now)
  useEffect(() => {
    if (seen) return
    const o = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true) }, { rootMargin: '-40px' })
    o.observe(ref.current!)
    return () => o.disconnect()
  }, [seen])
  // A transition, not .enter: on a card as big as the transactions table a keyframe animation made scroll frames slower.
  return <div ref={ref} {...rest} style={{ [now ? 'animationDelay' : 'transitionDelay']: `${delay}s`, ...style }}
    className={cn(now ? 'enter' : 'transition-[opacity,translate] duration-450 ease-settle', !seen && 'translate-y-[18px] opacity-0 motion-reduce:translate-y-0', className)} />
}
