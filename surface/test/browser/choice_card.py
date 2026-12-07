"""Answer the choice card from the browser checks.

When the decision model cannot tell the nearest library jobs apart, intake answers
POST /api/jobs with 300 and the composer shows a choice card instead of running a job.
The card carries one button per candidate and "None of these"; picking a candidate
re-posts the request with `chosenFrom`, the candidates' ids exactly as offered, and
"None of these" starts nothing and returns the request to the composer.

stub_check.py and phase1_check.py import this helper so the card is answered the same
way in every check.
"""

CHOICE_CARD = '[data-choice-card]'


def choice_card_up(page) -> bool:
    """Whether a choice card is on the page right now."""
    locator = page.locator(CHOICE_CARD)
    return locator.count() > 0 and locator.first.is_visible()


def wait_for_choice_card(page, timeout=15000):
    """Wait for a choice card; return its locator, or None when none appears."""
    try:
        page.wait_for_selector(CHOICE_CARD, timeout=timeout)
    except Exception:
        return None
    return page.locator(CHOICE_CARD).first


def offered(page):
    """The job ids the choice card on the page offers, best first."""
    return page.locator(CHOICE_CARD + ' .choice-candidate').evaluate_all('els => els.map(el => el.dataset.choice)')


def answer_choice_card(page, job_id, timeout=15000):
    """Answer a choice card with `job_id`, as the person who asked for that job would.

    Returns None when no card appears. When the card does not offer `job_id`, nothing is
    clicked and AssertionError names what it offered: a person whose job is not on the card
    does not pick another one. The card's own buttons are keyboard-reachable; clicking them
    is what the person does.
    """
    card = wait_for_choice_card(page, timeout=timeout)
    if card is None:
        return None
    choices = offered(page)
    if job_id not in choices:
        raise AssertionError('the choice card offered ' + ', '.join(choices) + ', not ' + job_id)
    card.locator(f'[data-choice="{job_id}"]').first.click()
    return job_id


def answer_none_of_these(page, timeout=15000):
    """Answer a choice card with "None of these" and return whether one was up."""
    card = wait_for_choice_card(page, timeout=timeout)
    if card is None:
        return False
    card.locator('[data-choice="none"]').click()
    return True
