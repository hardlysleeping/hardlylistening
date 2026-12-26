"""Keep Social track votes and Subsonic ratings in step (option B).

Upvote maps to a 5-star Subsonic rating, downvote to 1 star, and clearing a vote clears the
rating. A rating a Subsonic client writes is still stored exactly in `listening_ratings`; its
mirrored vote maps 4-5 to up, 1-2 to down, and 3 or 0 to no vote. Only tracks have a Subsonic
rating, so album and playlist votes are left alone.
"""
from library import service as library_service
from social import service as social_service


def rating_for_vote(value: int) -> int:
    return 5 if value == 1 else 1 if value == -1 else 0


def vote_for_rating(rating: int) -> int:
    if rating >= 4:
        return 1
    if rating in (1, 2):
        return -1
    return 0


def vote(store, kind, target, member, value):
    """Cast a Social vote, and mirror track votes into the Subsonic rating."""
    summary = social_service.vote(store, kind, target, member, value)
    if kind == 'track':
        library_service.rate(store, member['id'], int(target), rating_for_vote(value))
    return summary


def set_rating(store, track_id, member, rating):
    """Store an incoming Subsonic rating exactly, and mirror it into the track vote."""
    rating = max(0, min(int(rating), 5))
    summary = social_service.vote(store, 'track', str(int(track_id)), member,
                                  vote_for_rating(rating))
    library_service.rate(store, member['id'], int(track_id), rating)
    return summary
