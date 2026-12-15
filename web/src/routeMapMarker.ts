export function createRouteStopMarker(number: number, name: string, onSelect?: () => void): HTMLElement {
  const marker = document.createElement(onSelect ? 'button' : 'span');
  if (marker instanceof HTMLButtonElement && onSelect) {
    marker.type = 'button';
    marker.addEventListener('click', onSelect);
  } else {
    marker.setAttribute('role', 'img');
  }
  marker.className = 'route-marker';
  marker.title = `${number}. ${name}`;
  marker.setAttribute('aria-label', marker.title);

  const label = document.createElement('span');
  label.className = 'route-marker-number';
  label.setAttribute('aria-hidden', 'true');
  label.textContent = String(number);
  marker.append(label);
  return marker;
}
