const registrationForm = document.getElementById('registrationForm');
const registrationSubmit = registrationForm.querySelector('.registration-submit');
const registrationStatus = document.getElementById('registrationStatus');
const registrationCountdown = document.getElementById('registrationCountdown');
const registrationContent = document.getElementById('registrationContent');
const registrationConfirmation = document.getElementById('registrationConfirmation');
const closedMessage = 'Registration is closed. The deadline was 28 January 2027 at 6:00 p.m. Kenya time.';
let countdownInterval;
let registrationClosed = false;
let statusRequest = 0;

function closeRegistration() {
  registrationClosed = true;
  clearInterval(countdownInterval);
  registrationContent.hidden = true;
  registrationCountdown.classList.remove('is-urgent');
  registrationCountdown.textContent = closedMessage;
}

async function updateRegistrationAvailability() {
  if (registrationClosed) return;
  const request = ++statusRequest;
  clearInterval(countdownInterval);
  registrationContent.hidden = true;
  registrationCountdown.classList.remove('is-urgent');
  registrationCountdown.textContent = 'Checking registration availability...';
  try {
    const response = await fetch('/api/register', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Registration status returned ${response.status}.`);
    const result = await response.json();
    const deadline = Date.parse(result.deadline);
    const serverTime = Date.parse(result.serverTime);
    if (!Number.isFinite(deadline) || !Number.isFinite(serverTime)) {
      throw new Error('Registration status returned invalid dates.');
    }
    if (request !== statusRequest || registrationClosed) return;
    const start = performance.now();

    function updateCountdown() {
      const seconds = Math.max(0, Math.ceil((deadline - serverTime - (performance.now() - start)) / 1000));
      if (seconds === 0) {
        closeRegistration();
        return;
      }
      const days = Math.floor(seconds / 86400);
      const hours = Math.floor((seconds % 86400) / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const formatUnit = (value, unit) => `${value} ${unit}${value === 1 ? '' : 's'}`;
      registrationCountdown.classList.toggle('is-urgent', seconds <= 10 * 86400);
      registrationCountdown.textContent = `Registration closes in: ${formatUnit(days, 'day')}, ${formatUnit(hours, 'hour')}, ${formatUnit(minutes, 'minute')}, ${formatUnit(seconds % 60, 'second')}.`;
      registrationContent.hidden = false;
    }

    clearInterval(countdownInterval);
    updateCountdown();
    if (!registrationClosed) countdownInterval = setInterval(updateCountdown, 1000);
  } catch (error) {
    if (request !== statusRequest || registrationClosed) return;
    console.error('Registration status check failed:', error);
    clearInterval(countdownInterval);
    registrationContent.hidden = true;
    registrationCountdown.textContent = 'We could not check whether registration is open. Please refresh the page and try again.';
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) updateRegistrationAvailability();
});
updateRegistrationAvailability();

registrationForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  registrationSubmit.disabled = true;
  registrationStatus.dataset.state = 'pending';
  registrationStatus.textContent = 'Submitting your registration...';
  let registrationSaved = false;

  try {
    const response = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(registrationForm).entries()))
    });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 410) closeRegistration();
      registrationStatus.dataset.state = 'error';
      registrationStatus.textContent = result.error || 'We could not submit your registration. Please try again.';
      return;
    }
    if (response.status !== 201) {
      registrationStatus.dataset.state = 'error';
      registrationStatus.textContent = 'We could not confirm your registration. Please contact the event organizers before submitting again.';
      return;
    }

    registrationForm.reset();
    registrationStatus.dataset.state = 'success';
    registrationStatus.textContent = 'Your registration has been received. Thank you!';
    registrationSaved = true;
  } catch (error) {
    console.error('Registration submission failed:', error);
    registrationStatus.dataset.state = 'error';
    registrationStatus.textContent = 'We could not reach the registration service. Please try again later.';
  } finally {
    registrationSubmit.disabled = false;
  }
  if (registrationSaved) registrationConfirmation.showModal();
});
