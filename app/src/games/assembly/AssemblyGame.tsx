"use client";

import { useEffect, useRef } from "react";

import { mountGame } from "./runtime";
import type messages from "./uk.json";

export default function AssemblyGame({ ui }: { ui: typeof messages }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (root.current) return mountGame(root.current, ui);
  }, [ui]);
  return (
    <div id="assembly-game" ref={root}>
      <svg className="definitions" width="0" height="0" aria-hidden="true">
        <defs>
          <filter
            id="assembly-blueprint"
            x="-12%"
            y="-12%"
            width="124%"
            height="124%"
            colorInterpolationFilters="sRGB"
          >
            <feMorphology
              in="SourceAlpha"
              operator="dilate"
              radius="2"
              result="edge"
            />
            <feFlood floodColor="#ffbe7f" result="light" />
            <feComposite in="light" in2="edge" operator="in" result="outline" />
            <feColorMatrix
              in="SourceGraphic"
              type="matrix"
              values=".12 .23 .08 0 .145 .11 .20 .07 0 .126 .10 .19 .07 0 .11  0 0 0 1 0"
              result="ink"
            />
            <feMerge>
              <feMergeNode in="outline" />
              <feMergeNode in="ink" />
            </feMerge>
          </filter>
          <symbol id="assembly-check" viewBox="0 0 24 24">
            <path d="m5 12 4 4 10-10" />
          </symbol>
          <symbol id="assembly-bulb" viewBox="0 0 24 24">
            <path d="M9 18h6m-5 3h4M9 15c0-2-4-3.2-4-7a7 7 0 1 1 14 0c0 3.8-4 5-4 7Zm3-1v-4m-2-2 2 2 2-2" />
          </symbol>
          <symbol id="assembly-retry" viewBox="0 0 24 24">
            <path d="M3 4v6h6M4 9a8.5 8.5 0 1 1 .8 8" />
          </symbol>
          <symbol id="assembly-palette" viewBox="0 0 24 24">
            <path d="M12 3a9 9 0 1 0 0 18c3.6 0-.6-6 4-6h2c5 0 4-12-6-12Z" />
            <path d="M7 10h.1M10 7h.1M15 8h.1M7.5 15h.1" strokeWidth="2.7" />
          </symbol>
        </defs>
      </svg>
      <div className="toolbar">
        <h1>
          <span>{ui.verb}</span> <em>{ui.noun}</em>
        </h1>
        <nav aria-label={ui.controls}>
          <button
            className="tool"
            id="assembly-reset"
            aria-label={ui.reset}
            title={ui.reset}
          >
            <svg className="icon">
              <use href="#assembly-retry" />
            </svg>
          </button>
          <button
            className="tool"
            id="assembly-audio"
            aria-label={ui.audio}
            aria-pressed="false"
            title={ui.audio}
          >
            <svg className="icon" viewBox="0 0 24 24">
              <path d="M3 9h4l5-4v14l-5-4H3z" />
              <path className="muted" d="m16 10 5 5m-5 0 5-5" />
              <path
                className="unmuted"
                d="M16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"
              />
            </svg>
          </button>
          <button
            className="tool"
            id="assembly-help"
            aria-label={ui.help}
            title={ui.help}
          >
            <svg className="icon" viewBox="0 0 24 24">
              <path d="M7.7 8a4.4 4.4 0 1 1 6.5 3.4Q12 12.6 12 15" />
              <circle
                cx="12"
                cy="19"
                r="1.25"
                fill="currentColor"
                stroke="none"
              />
            </svg>
          </button>
        </nav>
      </div>
      <div id="assembly-hud">
        <div className="stat" title={ui.time}>
          <svg className="icon clock" viewBox="0 0 24 24">
            <circle cx="12" cy="14" r="8" />
            <path d="M10 2h4m-2 0v3m7 2 1-1m-8 4v4l2 1" />
          </svg>
          <time id="assembly-time" aria-label={ui.gameTime}>
            00:00.0
          </time>
        </div>
        <div
          className="progress"
          role="progressbar"
          aria-label={ui.progress}
          aria-valuemin={0}
          aria-valuemax={6}
          aria-valuenow={0}
        >
          <div className="meter">
            <i></i>
            <i></i>
            <i></i>
            <i></i>
            <i></i>
            <i></i>
          </div>
          <span>
            <b id="assembly-count">0</b> / 6
          </span>
        </div>
        <div className="stat" title={ui.best}>
          <svg className="icon trophy" viewBox="0 0 24 24">
            <path d="M7 3h10v5c0 4-2 6-5 7-3-1-5-3-5-7ZM12 15v4m-4 2h8M7 5H3v1c0 4 2 5 5 5m9-6h4v1c0 4-2 5-5 5" />
          </svg>
          <span id="assembly-best" aria-label={ui.personal}>
            --:--.-
          </span>
        </div>
      </div>
      <section id="assembly-play" aria-label={ui.play}>
        <div id="assembly-stage">
          <div className="aura"></div>
          <div className="podium">
            <div></div>
          </div>
          <div id="assembly-model" role="img" aria-label={ui.outline}>
            <svg
              id="assembly-layers"
              viewBox="0 0 600 760"
              role="presentation"
            ></svg>
          </div>
        </div>
        <div id="assembly-parts" role="group" aria-label={ui.parts}></div>
        <div id="assembly-actions">
          <div className="instruction">
            <svg className="icon" id="assembly-touch" viewBox="0 0 32 32">
              <path d="M8 21c-1.7-3 1.7-5.7 4-3l2 2V10a2 2 0 0 1 4 0v6-1a2 2 0 0 1 4 .3v1a2 2 0 0 1 4 .6v5.5C26 27 23 29 19 29h-2c-3 0-5-1.5-6.5-4ZM9.5 14a7 7 0 1 1 12-1.5" />
            </svg>
            <div id="assembly-copy" role="status">
              <strong id="assembly-headline" hidden></strong>
              <span id="assembly-message">{ui.message}</span>
            </div>
          </div>
          <button id="assembly-hint" className="action">
            <svg className="icon">
              <use href="#assembly-bulb" />
            </svg>
            <span>{ui.hint}</span>
          </button>
          <button id="assembly-again" className="action primary" hidden>
            <svg className="icon">
              <use href="#assembly-retry" />
            </svg>
            {ui.again}
          </button>
        </div>
      </section>
      <dialog id="assembly-rules" aria-labelledby="assembly-rules-title">
        <button className="tool close" aria-label={ui.close}>
          <svg className="icon" viewBox="0 0 24 24">
            <path d="m6 6 12 12M6 18 18 6" />
          </svg>
        </button>
        <h2 id="assembly-rules-title">{ui.help}</h2>
        <p>
          {ui.goal} <b>{ui.first}</b> {ui.move}
        </p>
        <p>{ui.sequence}</p>
        <p>
          {ui.clock} <b>{ui.seconds}</b>. {ui.free}
        </p>
        <p>{ui.finish}</p>
        <button className="action primary" id="assembly-resume">
          {ui.resume}
        </button>
      </dialog>
      <div id="assembly-part" hidden>
        <button className="piece" type="button">
          <span className="preview" aria-hidden="true">
            <svg className="piece-art" preserveAspectRatio="xMidYMid meet">
              <use />
            </svg>
          </span>
          <span className="label"></span>
          <span className="badge">
            <svg className="icon">
              <use href="#assembly-check" />
            </svg>
          </span>
        </button>
      </div>
    </div>
  );
}
