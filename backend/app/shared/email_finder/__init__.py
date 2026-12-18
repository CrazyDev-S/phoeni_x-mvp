"""A person's real email: our own finder first, then a chain of contact services.

``own`` finds it from the person's name and their company's domain: an
address of theirs published on a page (verified), or the address the domain's
known pattern makes when two or more real addresses agree on it (likely,
labelled so). When it can't verify, the user's own free keys are asked in
turn (Apollo, Prospeo, Bytemine, Hunter) until one has a verified address;
their unverified, guessed or catch-all answers are dropped. A raw guess is
never shown. What is found is kept for the whole team: per person, and per
domain as the addresses that teach its pattern. See ``chain.find_emails``.
"""
