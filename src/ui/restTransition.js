export async function withRestTransition(action, sleep, doc = document, options = {}) {
  const overlay = doc.createElement('div');
  overlay.className = 'rest-eyes';
  overlay.setAttribute('role', 'status');
  overlay.setAttribute('aria-live', 'polite');

  const vignette = doc.createElement('div');
  vignette.className = 'rest-eyes-vignette';

  const lidTop = doc.createElement('div');
  lidTop.className = 'rest-eyes-lid rest-eyes-lid-top';

  const lidBottom = doc.createElement('div');
  lidBottom.className = 'rest-eyes-lid rest-eyes-lid-bottom';

  const card = doc.createElement('div');
  card.className = 'rest-eyes-card';

  const startDay = Number(options?.currentDay) || (typeof window !== 'undefined' && window.__currentDay) || 1;

  const dayBadge = doc.createElement('div');
  dayBadge.className = 'rest-eyes-day-badge';
  dayBadge.textContent = sleep ? `Día ${startDay}` : `Día ${startDay} · 14:00`;

  const icon = doc.createElement('div');
  icon.className = 'rest-eyes-icon';
  icon.textContent = sleep ? '🌙' : '☕';

  const message = doc.createElement('span');
  message.className = 'rest-eyes-title';
  message.textContent = sleep ? 'Cerrando la jornada… Hasta el amanecer.' : 'Cerrando los ojos… Recuperando fuerzas.';

  const subtitle = doc.createElement('small');
  subtitle.className = 'rest-eyes-sub';
  subtitle.textContent = sleep ? `Fin de la jornada · Descanso en Casa Rural` : 'Comida campesina y respiro en el corredor';

  const breathBar = doc.createElement('div');
  breathBar.className = 'rest-eyes-progress';
  const breathFill = doc.createElement('div');
  breathFill.className = 'rest-eyes-progress-fill';
  breathBar.appendChild(breathFill);

  card.appendChild(dayBadge);
  card.appendChild(icon);
  card.appendChild(message);
  card.appendChild(subtitle);
  card.appendChild(breathBar);

  overlay.appendChild(vignette);
  overlay.appendChild(lidTop);
  overlay.appendChild(lidBottom);
  overlay.appendChild(card);
  doc.body.appendChild(overlay);

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  try {
    await wait(30);
    // Primer parpadeo pesado (somnolencia)
    overlay.classList.add('drowsy');
    await wait(320);
    // Cierre completo y suave de párpados
    overlay.classList.add('closed');
    await wait(700);
    const result = await action();
    overlay.classList.add('restored');

    const isSuccess = result?.success !== false;
    const targetDay = result?.newDay || result?.state?.day || (sleep ? startDay + 1 : startDay);

    if (sleep && isSuccess) {
      dayBadge.className = 'rest-eyes-day-badge rest-day-counted';
      dayBadge.textContent = `Día ${startDay} ➔ Día ${targetDay}`;
      icon.textContent = '🌅';
      message.textContent = `¡Ha comenzado el Día ${targetDay}!`;
      subtitle.textContent = '07:00 · Amanecer en la finca · Energía campesina al 100%';
    } else if (!sleep && isSuccess) {
      dayBadge.className = 'rest-eyes-day-badge';
      dayBadge.textContent = `Día ${targetDay} · 14:00 (Tarde)`;
      icon.textContent = '☕';
      message.textContent = '¡Comida campesina y siesta reparadora!';
      subtitle.textContent = '14:00 · Energía al 100% · Una vez por día';
    } else {
      icon.textContent = 'ℹ️';
      message.textContent = result?.message || 'No se completó el descanso.';
      subtitle.textContent = 'Inténtalo de nuevo';
    }

    await wait(650);
    return result;
  } finally {
    overlay.classList.remove('closed');
    overlay.classList.add('waking');
    await wait(520);
    overlay.classList.remove('drowsy');
    await wait(320);
    overlay.remove();
  }
}
