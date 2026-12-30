/** Main characters and guests count alike. */
export const crowdNote = count => count > 2
    ? `Large cast (${count} invited characters): best with a state-of-the-art model and significantly raises prompt token cost, which grows with everybody you invite.`
    : '';
